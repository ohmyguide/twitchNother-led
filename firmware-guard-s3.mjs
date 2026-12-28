// Fixed offsets for the T-Energy S3 build only. A JSON manifest never supplies
// an arbitrary destination or filename. Write the new bootloader last.
const layout = Object.freeze({
  app:        [0x10000, 0x10000, 0x300000],
  boot_app0:  [0xe000,  0x2000, 0x2000],
  partitions: [0x8000,  0xc00, 0xc00],
  bootloader: [0,       0x1000, 0x8000]
});
const fixed = ['bootloader','partitions','boot_app0'];
const pin = {
  bootloader: 'bc046d31a3f9afffe952e2add427e0dc94a16f9344b28a274706bdf5fd8b1036',
  partitions: '9449a7020364b6a821261c8962f7683850809e13a8cd6c31dde7fe53308126b5',
  boot_app0: 'f94c5d786a7a8fab06ac5d10e33bf37711a6697636dc037559ea19cc410a17f0'
};

function need(condition, reason){
  if(!condition) throw new Error(reason);
}

export function assertRelease(r){
  need(r?.version==='6.3-S3.1' && r.target==='LILYGO T-Energy S3' &&
    r.chip==='ESP32-S3' && r.flash===16777216 && r.psram===8388608 &&
    r.parts && Object.keys(r.parts).length===4, 'Неизвестный пакет прошивки.');
  for(const [name,[address,min,max]] of Object.entries(layout)){
    const p=r.parts[name];
    need(p?.file===name+'.bin' && p.offset===address && Number.isSafeInteger(p.size) &&
      p.size>=min && p.size<=max && p.size%4===0 &&
      /^[a-f0-9]{64}$/.test(p.sha256) && /^[a-f0-9]{32}$/.test(p.md5) &&
      (!pin[name] || p.sha256===pin[name]), 'Неверное описание файла '+name+'.');
  }
  return r;
}

export async function sha256(bytes){
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}

export async function verifyPackage(release,images){
  assertRelease(release);
  for(const name of Object.keys(layout)){
    const bytes=images[name], p=release.parts[name];
    need(bytes instanceof Uint8Array && bytes.length===p.size &&
         await sha256(bytes)===p.sha256, 'Файл '+name+' не прошёл проверку SHA-256.');
    if(name==='app' || name==='bootloader'){
      need(bytes[0]===0xe9 && bytes[2]===2 && bytes[3]===0x4f &&
           bytes[12]===9 && bytes[13]===0 && bytes[23]===1,
           'Образ '+name+' не для ESP32-S3 16 МБ DIO.');
      const footer=Array.from(bytes.slice(-32),n=>n.toString(16).padStart(2,'0')).join('');
      need(await sha256(bytes.subarray(0,-32))===footer, 'Повреждён заголовок или содержимое '+name+'.');
    }
  }
}

export function checkSecurity(info){
  const flags=info?.parsedFlags;
  need(info?.chipId===9 && flags?.SECURE_BOOT_EN===false &&
    flags?.SECURE_DOWNLOAD_ENABLE===false && info.flashCryptCnt===0,
    'Защищённая плата или нет подтверждения режима загрузки. Установка заблокирована.');
}

async function digest(loader,part){
  const value=String(await loader.flashMd5sum(part.offset,part.size)).toLowerCase();
  need(/^[0-9a-f]{32}$/.test(value),'Плата не подтвердила контрольную сумму.');
  return value;
}

async function inspect(loader,release){
  assertRelease(release);
  need(loader.chip?.CHIP_NAME==='ESP32-S3' && loader.chip.IMAGE_CHIP_ID===9 &&
    loader.chip.BOOTLOADER_FLASH_OFFSET===0,'Этот установщик работает только с ESP32-S3.');
  checkSecurity(await loader.getSecurityInfo());
  need(await loader.chip.getPsramCap(loader)===1,'Не подтверждена встроенная PSRAM 8 МБ.');
  need(loader.IS_STUB && await loader.detectFlashSize()==='16MB','Не подтверждена Flash 16 МБ.');
  const mac=await loader.chip.readMac(loader);
  need(typeof mac==='string' && /^([a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(mac), 'Не удалось определить устройство.');
  const sums=[];
  for(const name of fixed)sums.push(await digest(loader,release.parts[name]));
  const matches=fixed.every((name,i)=>sums[i]===release.parts[name].md5);
  return {mac,sums,mode:matches?'update':'install'};
}

// Inspect ROM security before loading the temporary esptool stub into RAM.
export async function probe(loader,release,manual=false){
  assertRelease(release);
  await loader.detectChip(manual?'no_reset':'default_reset');
  need(loader.chip?.CHIP_NAME==='ESP32-S3','Выбрана другая плата. Нужна ESP32-S3.');
  checkSecurity(await loader.getSecurityInfo());
  await loader.chip.postConnect(loader);
  await loader.runStub();
  return inspect(loader,release);
}

// Check the same board and layout again after the user has reviewed the plan.
export async function flash(loader,release,images,plan,consent,progress=()=>{}){
  need(consent===true && plan,'Подтверди тип платы и выбранный режим.');
  await verifyPackage(release,images);
  const now=await inspect(loader,release);
  need(now.mac===plan.mac && now.mode===plan.mode &&
       now.sums.every((value,i)=>value===plan.sums[i]), 'Устройство или разметка изменились. Подключись заново.');
  const keys=now.mode==='update'?['app']:Object.keys(layout);
  const total=keys.reduce((sum,k)=>sum+images[k].length,0);
  let done=0;
  for(const key of keys){
    const part=release.parts[key], data=images[key];
    progress(key,done/total,false);
    await loader.writeFlash({
      fileArray:[{address:layout[key][0],data}],
      flashMode:'keep',flashSize:'keep',flashFreq:'keep',eraseAll:false,compress:true,
      reportProgress(_index,n,count){
        if(count>0)progress(key,(done+Math.min(1,n/count)*data.length)/total,false);
      }
    });
    need(await digest(loader,part)===part.md5, 'После записи не совпала контрольная сумма '+key+'.');
    done+=data.length;
    progress(key,done/total,true);
  }
  return keys;
}
