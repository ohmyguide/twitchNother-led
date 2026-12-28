import assert from 'node:assert/strict';
import {readFileSync as read} from 'node:fs';
import {createHash} from 'node:crypto';
import {probe,flash,assertRelease,verifyPackage,sha256} from '../firmware-guard-s3.mjs';
import vm from 'node:vm';
const dir='firmware/s3-1/';
const release=JSON.parse(read(dir+'release.json','utf8'));
const parts=release.parts;
const images=Object.fromEntries(Object.entries(parts).map(([k,p])=>[k,new Uint8Array(read(dir+p.file))]));
await verifyPackage(release,images);
const md5=b=>createHash('md5').update(b).digest('hex');
for(const [k,p] of Object.entries(parts))assert.equal(md5(images[k]),p.md5);
for(const [name,hash] of Object.entries(release.source_sha256))
  assert.equal(await sha256(read('source/Twitch_LED_S3/'+name)),hash,name);
const fw=read('source/Twitch_LED_S3/Twitch_LED_S3.ino','utf8');
const ver=fw.match(/"(VERSION TWITCHLED [^"]+)"/)[1];
assert.ok(ver.includes('TENERGY_S3 S3.1'));
for(const line of ['DIN_PIN 11','CLK_PIN 12','CS_PIN 10','BATTERY_ADC_PIN=3','setRxBufferSize(4096)','useBuiltinCACertBundle()','showText("S3 OK"'])
  assert.ok(fw.includes(line),line);
assert.ok(!fw.includes('setInsecure('));
assert.ok(read('source/Twitch_LED_S3/VideoV63.h').equals(read('source/VideoV63.h')));
for(const k of Object.keys(parts)){
  const r=structuredClone(release); r.parts[k].offset=0x9000;
  assert.throws(()=>assertRelease(r));
  const clone=structuredClone(images); clone[k][35]^=1;
  await assert.rejects(verifyPackage(release,clone),/SHA-256/);
}
const wrong=structuredClone(images), r=structuredClone(release);
wrong.app[12]=0; r.parts.app.sha256=await sha256(wrong.app);
await assert.rejects(verifyPackage(r,wrong),/ESP32-S3/);
function mock(initial=false){
  const mem=new Map(initial?Object.values(parts).map(p=>[p.offset,p.md5]):[]);
  return {
    writes:[],mem,mac:'00:11:22:33:44:55',size:'16MB',psram:1,IS_STUB:false,
    security:{chipId:9,flashCryptCnt:0,parsedFlags:{SECURE_BOOT_EN:false,SECURE_DOWNLOAD_ENABLE:false}},
    chip:{CHIP_NAME:'ESP32-S3',IMAGE_CHIP_ID:9,BOOTLOADER_FLASH_OFFSET:0,
          getPsramCap:async x=>x.psram,postConnect:async()=>{},readMac:async x=>x.mac},
    async getSecurityInfo(){return this.security},
    async detectChip(mode){this.mode=mode},
    async runStub(){this.IS_STUB=true},
    async detectFlashSize(){return this.size},
    async flashMd5sum(addr,n){
      assert.ok(Object.values(parts).some(p=>p.offset===addr&&p.size===n));
      return mem.get(addr)||'1'.repeat(32);
    },
    async writeFlash(opts){
      assert.equal(opts.eraseAll,false);
      assert.equal(opts.fileArray.length,1);
      const {address,data}=opts.fileArray[0];
      assert.ok(address+data.length<=0x9000 || address>=0xe000);
      assert.ok(address+data.length<=0x310000);
      mem.set(address,this.bad?'0'.repeat(32):md5(data));
      this.writes.push(address);
      opts.reportProgress(0,data.length,data.length);
    }
  };
}
for(const alter of [
  b=>b.chip.CHIP_NAME='ESP32',b=>b.chip.CHIP_NAME='ESP32-S2',b=>b.size='4MB',b=>b.size=undefined,
  b=>b.psram=2,b=>b.security.chipId=0,b=>b.security.flashCryptCnt=1,
  b=>b.security.parsedFlags.SECURE_BOOT_EN=true,b=>b.security.parsedFlags.SECURE_DOWNLOAD_ENABLE=true,
  b=>b.security=null,b=>b.mem.set(0,'invalid')
]){
  const b=mock();alter(b);await assert.rejects(probe(b,release));assert.deepEqual(b.writes,[]);
}
const board=mock();
const plan=await probe(board,release,true);
assert.equal(plan.mode,'install');assert.equal(board.mode,'no_reset');assert.deepEqual(board.writes,[]);
await assert.rejects(flash(board,release,images,plan,false));
await assert.rejects(flash(board,release,wrong,plan,true));
board.mac='00:11:22:33:44:56';
await assert.rejects(flash(board,release,images,plan,true));
assert.deepEqual(board.writes,[]);board.mac=plan.mac;
await flash(board,release,images,plan,true);
assert.deepEqual(board.writes,[0x10000,0xe000,0x8000,0]);
const update=await probe(board,release);assert.equal(update.mode,'update');
board.writes.length=0;
await flash(board,release,images,update,true);assert.deepEqual(board.writes,[0x10000]);
board.mem.set(0x8000,'7'.repeat(32));
await assert.rejects(flash(board,release,images,update,true));assert.deepEqual(board.writes,[0x10000]);
const failure=mock();failure.bad=true;
await assert.rejects(flash(failure,release,images,await probe(failure,release),true),/сумма/);
assert.deepEqual(failure.writes,[0x10000]);
console.log('PASS S3 package, chip, memory, security flags, consent, layout, preflight, first install, update and interrupted write');

// The S3 editor has an independent draft and must never send programs to a
// classic 6.3 board, even though its SCRIPT2 opcodes are compatible.
const elements=new Map();
function el(id){
  if(!elements.has(id))elements.set(id,{style:{},value:'',dataset:{},classList:{add(){},remove(){},toggle(){}},
    addEventListener(){},append(){},replaceChildren(){},setAttribute(){},textContent:'',disabled:false});
  return elements.get(id);
}
const scripts=read('logic-s3.js','utf8');
const ctx={document:{getElementById:el,createElement:()=>el(Symbol()),querySelectorAll:()=>[],addEventListener(){}},
  window:{},localStorage:{getItem:()=>null,setItem(){}},TextEncoder,TextDecoder,Intl,URL,Blob,btoa,atob,console,
  setTimeout:()=>1,clearTimeout(){}};
vm.runInNewContext(scripts.replace(/\}\)\(\);\s*$/,'window.qa={onSerialLine,importProject,validateAndCompile,dropSession};})();'),ctx);
const qa=ctx.window.qa;
for(const line of [ver.split(' TENERGY_S3')[0],ver.replace(' LIVE1',''),ver.replace('6.3 ','6.2 ')]){
  qa.onSerialLine(line);
  assert.ok(el('sendScript').disabled&&el('testMatrix').disabled&&el('wifiSave').disabled);
}
qa.onSerialLine(ver);
qa.onSerialLine('BOARD T-ENERGY-S3 flash=16777216 psram=8388608 bat_mv=3820 din=11 clk=12 cs=10');
assert.match(el('s3board').textContent,/3,82 В/);
assert.ok(!el('sendScript').disabled&&!el('testMatrix').disabled);
qa.importProject({schema:62,steps:[{kind:'text',text:'ПРИВЕТ',speed:55,pause:300}]});
assert.equal(qa.validateAndCompile().errors.length,0);
qa.importProject({schema:63,steps:[{kind:'video'}]});
assert.equal(qa.validateAndCompile().commands[0],'VIDEO PLAY');
qa.dropSession(); assert.ok(el('sendScript').disabled && el('testMatrix').disabled);
console.log('PASS S3 USB gate, board voltage, script upload controls, v6.2 import, video and disconnect');
