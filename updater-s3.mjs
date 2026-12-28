import {assertRelease,verifyPackage,probe,flash,sha256} from './firmware-guard-s3.mjs';

const $=id=>document.getElementById(id);
const base=new URL('./firmware/s3-1/',document.baseURI);
const names={app:'Приложение',boot_app0:'Выбор раздела',partitions:'Таблица разделов',bootloader:'Загрузчик'};
let release=null,images={},serial=null,loader=null,plan=null,busy=false;
const original=$('notice').textContent;
const initial=$('consent').textContent;

function log(msg){
  $('log').textContent+=new Date().toLocaleTimeString('ru-RU')+'  '+msg+'\n';
  $('log').scrollTop=$('log').scrollHeight;
}
function state(msg,style=''){
  $('state').textContent=msg;
  $('state').dataset.style=style;
  log(msg);
}
function controls(){
  $('connect').disabled=busy||!release||!!serial;
  $('manual').disabled=busy||!!serial;
  $('disconnect').disabled=busy||!serial;
  $('ack').disabled=busy||!plan;
  $('flash').disabled=busy||!plan||!$('ack').checked;
}
function resetPlan(){
  plan=null;
  $('ack').checked=false;
  $('consent').textContent=initial;
  $('notice').textContent=original;
  $('notice').className='';
  $('mode').textContent='Установи прошивку';
  $('flash').textContent='Записать по USB';
}
function describe(plan){
  const first=plan.mode==='install';
  $('device').textContent='ESP32-S3 · Flash 16 МБ · PSRAM 8 МБ';
  $('device').className='ok';
  $('notice').className=first?'warn':'';
  $('mode').textContent=first?'Первая установка':'Обновление';
  $('notice').textContent=first?
    'Загрузчик или разметка отличаются. Будут записаны программа, выбор загрузочного раздела, таблица разделов и загрузчик. Прежняя прошивка будет заменена, данные могут стать недоступны.':
    'Загрузчик, разметка и выбор раздела совпадают. Запишется только приложение. Сценарий, Wi-Fi и видео останутся на плате.';
  $('consent').textContent=first?
    'У меня LILYGO T-Energy S3. Разрешаю заменить прошивку и разметку. Важные данные сохранены.':
    'У меня LILYGO T-Energy S3. Разрешаю обновить приложение.';
  $('flash').textContent=first?'Установить S3.1':'Обновить приложение';
  state('Проверка пройдена. Подтверди режим записи.','ok');
}
async function file(name){
  const resp=await fetch(new URL(name,base),{cache:'no-store',redirect:'error'});
  if(!resp.ok)throw Error('Файл '+name+' недоступен. HTTP '+resp.status);
  return resp;
}
// Load exactly the reviewed esptool release. Only verified bytes are imported.
let tool=null;
async function getTool(){
  if(tool)return tool;
  for(const origin of ['https://cdn.jsdelivr.net/npm/','https://unpkg.com/']){
    try{
      const response=await fetch(origin+'esptool-js@0.7.1/bundle.js',
        {credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(15000)});
      if(!response.ok)continue;
      const bytes=new Uint8Array(await response.arrayBuffer());
      if(await sha256(bytes)!=='d6a4b0b7c9b747a7370cfa976164a962f56332d5faa7c3b45cdb95a2a8b1d456')continue;
      const url=URL.createObjectURL(new Blob([bytes],{type:'text/javascript'}));
      try{tool=await import(url);return tool;}finally{URL.revokeObjectURL(url);}
    }catch(error){log('esptool-js · '+error.message);}
  }
  throw Error('Не удалось загрузить проверенную библиотеку esptool-js. Проверь интернет.');
}
async function load(){
  try{
    if(!isSecureContext || !navigator.serial)throw Error('Нужен Chrome или Edge с Web Serial по HTTPS на компьютере.');
    const r=assertRelease(await (await file('release.json')).json());
    await Promise.all(Object.entries(r.parts).map(async([key,p])=>{
      images[key]=new Uint8Array(await (await file(p.file)).arrayBuffer());
    }));
    await verifyPackage(r,images);
    $('pkg').textContent='Logic '+r.version+' · 4 файла проверены по SHA-256.';
    await getTool();
    release=r;
    state('Готово к подключению. Выбери порт платы.');
  }catch(error){
    $('pkg').textContent='Запись заблокирована.';
    state(error.message,'error');
  }
  controls();
}
async function closePort(){
  try{await serial?.disconnect();}catch(e){log('USB · '+e.message);}
  serial=loader=null;
  resetPlan();
  $('device').className='';
  $('device').textContent='Порт закрыт.';
  controls();
}
$('connect').addEventListener('click',async()=>{
  if(!release||busy||serial)return;
  busy=true;
  controls();
  $('progress').value=0;
  $('pct').textContent='0%';
  try{
    const port=await navigator.serial.requestPort();
    state('Подключаюсь к загрузчику. Записи пока нет.');
    serial=new tool.Transport(port,false);
    const terminal={clean(){},write(){},writeLine(line){
      if(/chip|stub|error|reset|ESP32/i.test(line))log(String(line).trim().slice(0,200));
    }};
    loader=new tool.ESPLoader({transport:serial,baudrate:115200,terminal,debugLogging:false});
    plan=await probe(loader,release,$('manual').checked);
    describe(plan);
  }catch(error){
    const cancelled=error.name==='NotFoundError';
    await closePort();
    if(!cancelled)$('help').open=true;
    state(cancelled?'Порт не выбран.':'Ничего не записано. '+error.message,cancelled?'':'error');
  }finally{busy=false;controls();}
});
$('ack').addEventListener('change',controls);
$('disconnect').addEventListener('click',async()=>{
  if(busy||!serial)return;
  busy=true;controls();
  try{await loader?.after('hard_reset');}catch(e){log('При необходимости нажми RESET.');}
  await closePort();
  busy=false;controls();state('Отключено. Записи не было.');
});
$('flash').addEventListener('click',async()=>{
  if(busy||!plan||!$('ack').checked||!loader)return;
  if(plan.mode==='install'&&!confirm('Заменить заводскую программу и разметку LILYGO T-Energy S3? Прежние данные могут стать недоступны.'))return;
  busy=true;controls();
  let started=false;
  try{
    state('Повторная проверка перед записью…');
    let active='';
    await flash(loader,release,images,plan,$('ack').checked,(key,value,checked)=>{
      started=true;
      if(key!==active){state(names[key]+' · Не отключай USB.');active=key;}
      const pct=Math.min(checked?100:99,Math.floor(value*100));
      $('progress').value=pct;
      $('pct').textContent=pct+'%';
      if(checked)log(names[key]+' · MD5 совпадает.');
    });
    try{await loader.after('hard_reset');}catch(e){log('Автосброс не подтверждён. Нажми RESET.');}
    state('Запись и проверка завершены. Нажми RESET, открой конструктор S3 и подключись снова.','ok');
    $('editor').classList.remove('secondary');
  }catch(error){
    state((started?'Запись не подтверждена. Проверь журнал и подключись в режиме BOOT. ':'Запись не началась. ')+error.message,'error');
  }finally{await closePort();busy=false;controls();}
});
const glyphs=[0x26,0x49,0x49,0x49,0x32,0,0x22,0x41,0x49,0x49,0x36,0,0,0,0x3e,0x41,0x41,0x41,0x3e,0,0x7f,8,0x14,0x22,0x41];
for(let y=0;y<8;y++)for(let x=0;x<32;x++){
  const dot=document.createElement('b');
  if((glyphs[x-3]>>y)&1)dot.className='on';
  $('matrix').append(dot);
}
load();
