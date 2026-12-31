/* Firebase session, role-aware UI and recoverable local outbox. The archive is authoritative in Firestore. */
let cloudApi, account = null, cloudRole = null, cloudPhase = "loading", cloudMessage = "";
let cloudEpoch = 0, cloudStops = [], baseRevision = null, pendingState = false;
let cloudTimer, cloudJob = null, cloudConflict = null, backupSeed = null;
let members = null, membersMessage = "", onlineSession = false, firstRun = false, verifyResult = "";
const blankState = () => ({names:["Požrl","Sever"],rows:{},drafts:{}});
const isAdmin = () => cloudPhase === "ready" && cloudRole === "admin";
const canWrite = () => isAdmin() && !cloudConflict;
const pendingKey = () => storeKey + ".firebase.pending." + account?.uid;
const cacheKey = () => storeKey + ".firebase.cache." + account?.uid;
const confKey = () => storeKey + ".firebase.sheets." + account?.uid;
const safeLocal = key => {try{return JSON.parse(localStorage.getItem(key))}catch{return null}};
function localPut(key, value) {localStorage.setItem(key,JSON.stringify(value))}
function cleanCopy(value) {return JSON.parse(JSON.stringify(value))}
function cloudError(e) {
  const code=e?.code||"";
  if(code.includes("unauthorized-domain")) return "Domena ni dovoljena za Google prijavo. Preveri Firebase Authentication → Authorized domains.";
  if(code.includes("popup-blocked")) return "Brskalnik je blokiral prijavno okno. Odpri Matavun v običajnem zavihku brskalnika in poskusi znova.";
  if(code.includes("popup-closed")||code.includes("cancelled-popup")) return "Prijava je bila prekinjena. Poskusi znova.";
  if(code.includes("operation-not-allowed")) return "V Firebase Authentication omogoči prijavo z Googlom.";
  if(code.includes("permission-denied")) return "Dostop do Firestore ni dovoljen. Preveri svoj račun, vlogo in objavljena pravila.";
  if(code.includes("unavailable")||code.includes("network")||!navigator.onLine) return "Povezava ni na voljo. Nesinhronizirani podatki ostanejo na napravi.";
  return e?.message||"Povezave ni bilo mogoče vzpostaviti.";
}
function clearCloudSession() {
  cloudEpoch++;
  cloudStops.forEach(stop=>stop()); cloudStops=[];
  clearTimeout(cloudTimer); clearTimeout(syncTimer);
  account=null; cloudRole=null; cloudPhase="loading"; cloudMessage="";
  baseRevision=null; pendingState=false; cloudJob=null; cloudConflict=null; backupSeed=null;
  onlineSession=false; firstRun=false; members=null; membersMessage="";verifyResult="";
  db=blankState(); demo=false; tab=HOME; current=now; year=now.slice(0,4); metric=0; trend={type:"cost",id:"cost-all",from:"",to:"",unit:"month",scope:"0",compare:"none"}; statsScope="0"; invoiceImport=blankInvoiceImport(); meterImport=blankMeterImport();
  conf={}; token=""; expiry=0; detail=""; busy=false; plus=blankPlus();
}
function applyCloudState(remote,selectLatest=false) {
  verifyResult="";
  db=remote ? {...validate(remote.state), revision:remote.revision, changed:remote.state.changed} : blankState();
  if(cloudRole==="viewer") db.drafts={};
  baseRevision=remote?.revision??null;
  firstRun=cloudRole==="admin"&&!remote;
  if(selectLatest) {current=keys().at(-1)||now;year=current.slice(0,4);}
  if(isAdmin()&&remote) {
    try{localPut(cacheKey(),{state:db,revision:baseRevision,role:"admin"});}catch{}
  }
}
function storeOutbox() {
  localPut(pendingKey(),{state:db,base:baseRevision,backupSeed,role:"admin"});
}
function recoverPending(remote) {
  const record=safeLocal(pendingKey());
  if(!record?.state||record.role!=="admin") return;
  if(remote?.revision===record.state.revision) {
    localStorage.removeItem(pendingKey());
    return;
  }
  const state={...validate(record.state),revision:record.state.revision,changed:record.state.changed};
  db=state; baseRevision=record.base??null; pendingState=true; backupSeed=record.backupSeed||null; firstRun=false;
  current=keys().at(-1)||now;year=current.slice(0,4);
  if((remote?.revision??null)!==baseRevision) cloudConflict={remote};
}
const archiveLimit=900000;
const archiveBytes=data=>new TextEncoder().encode(JSON.stringify(data)).length;
function cloudWrite() {
  if(!canWrite()) return false;
  const previousRevision=db.revision,previousChanged=db.changed;
  try {
    const other=safeLocal(pendingKey());
    if(other?.state?.revision && other.state.revision!==previousRevision) {
      cloudConflict={remote:null,localTab:true};
      cloudMessage="Na tej napravi so še nesinhronizirani podatki drugega zavihka. Shrani svoj JSON in odpri aplikacijo znova.";
      render();
      return false;
    }
    const next={...db,revision:crypto.randomUUID(),changed:new Date().toISOString()};
    if(archiveBytes(next)>archiveLimit) throw Error("Arhiv presega omejitev te različice. Shrani JSON.");
    db=next;
    storeOutbox();
    firstRun=false;pendingState=true;cloudMessage="";verifyResult="";
    updateStatus();scheduleCloud(700);
    return true;
  } catch(e) {
    db.revision=previousRevision;db.changed=previousChanged;
    cloudMessage="Sprememba ni shranjena. "+cloudError(e);
    updateStatus();toast(cloudMessage);return false;
  }
}
function scheduleCloud(delay=700) {
  clearTimeout(cloudTimer);
  if(isAdmin()&&pendingState&&!cloudConflict&&onlineSession&&navigator.onLine)
    cloudTimer=setTimeout(flushCloud,delay);
}
async function flushCloud() {
  if(!canWrite()||!pendingState||cloudJob||!onlineSession||!navigator.onLine) return;
  const epoch=cloudEpoch, state=cleanCopy(db), base=baseRevision, seed=backupSeed;
  const job={revision:state.revision}; cloudJob=job;
  updateStatus();
  try {
    await cloudApi.save(state,base,seed);
    if(epoch!==cloudEpoch) return;
    baseRevision=state.revision; backupSeed=null;
    try{localPut(cacheKey(),{state,revision:baseRevision,role:"admin"});}catch{}
    if(db.revision===state.revision) {
      pendingState=false;
      const item=safeLocal(pendingKey());
      if(item?.state?.revision===state.revision) localStorage.removeItem(pendingKey());
    } else {
      try{storeOutbox();}catch(e){cloudMessage="Shrani JSON. "+cloudError(e);}
    }
    cloudMessage="";
    if(!pendingState) scheduleBackup();
    if(tab===SETTINGS && !["INPUT","TEXTAREA"].includes(document.activeElement?.tagName)) render();
  } catch(e) {
    if(epoch!==cloudEpoch) return;
    cloudMessage=cloudError(e);
    if(e.code==="matavun/conflict") {
      cloudConflict={remote:null};
      try{cloudConflict.remote=await cloudApi.read("admin")}catch{}
      render();
    } else if(e.code?.includes("permission-denied")) {
      onlineSession=false;
      toast(cloudMessage);
    } else scheduleCloud(8000);
  } finally {
    if(epoch===cloudEpoch&&cloudJob===job) {
      cloudJob=null;updateStatus();
      if(pendingState&&!cloudConflict&&onlineSession) scheduleCloud(cloudMessage?8000:700);
    }
  }
}
function receivedRemote(remote) {
  if(cloudPhase!=="ready") return;
  const rev=remote?.revision??null;
  if(rev===baseRevision || rev===cloudJob?.revision) return;
  if(cloudRole==="admin"&&pendingState) {
    if(rev===db.revision) {
      baseRevision=rev;pendingState=false;backupSeed=null;
      const item=safeLocal(pendingKey());
      if(item?.state?.revision===rev) localStorage.removeItem(pendingKey());
      updateStatus();scheduleBackup();return;
    }
    cloudConflict={remote};cloudMessage="Podatki so bili spremenjeni na drugi napravi.";render();return;
  }
  applyCloudState(remote,!keys().length); cloudMessage="";render();
  if(isAdmin()) scheduleBackup();
}
function listenerError(error) {
  cloudMessage=cloudError(error);onlineSession=false;
  if(error?.code?.includes("permission-denied")) {
    recordRole(null);
    // Drop private state from the interface immediately. A pending outbox remains under this UID.
    cloudPhase="denied"; cloudRole=null; db=blankState(); token=""; clearTimeout(syncTimer); clearTimeout(cloudTimer);
    cloudStops.forEach(stop=>stop());cloudStops=[];render();
  } else updateStatus();
}
function useBackupInfo(info) {
  if(!isAdmin()||busy||!info) return;
  if(info.client && conf.client && info.client!==conf.client) {token="";expiry=0;}
  conf={...conf,client:info.client||conf.client||"",id:info.id||"",head:info.head||"",last:info.last||"",time:info.time||0};
  try{localPut(confKey(),conf)}catch{}
  updateStatus();
  if(tab===SETTINGS&&!["INPUT","TEXTAREA"].includes(document.activeElement?.tagName)) render();
}
// An older admin cache or outbox must not override a newer role decision.
const roleKey = () => storeKey + ".firebase.role." + account.uid;
function recordRole(role){
  try{localPut(roleKey(),role==="admin"?"admin":"readonly");}catch{}
}
async function beginCloudSession(user) {
  clearCloudSession();
  const epoch=cloudEpoch;
  account=user;
  if(!user){cloudPhase="signedout";render();return}
  render();
  try {
    let role=await cloudApi.role(user);
    if(epoch!==cloudEpoch)return;
    recordRole(role);
    if(!["admin","viewer"].includes(role)) {
      cloudPhase="denied";cloudMessage="Ta Google račun nima dodeljene vloge. Administrator mora dodati njegov e-naslov.";render();return;
    }
    cloudRole=role;
    const remote=await cloudApi.read(role);
    if(epoch!==cloudEpoch)return;
    cloudPhase="ready";onlineSession=true;
    applyCloudState(remote,true);
    if(isAdmin()) {
      conf=safeLocal(confKey())||{};
      recoverPending(remote);
      try{const info=await cloudApi.backupInfo(); if(epoch!==cloudEpoch)return; if(info)useBackupInfo(info);}catch(e){detail=cloudError(e);}
    }
    if(epoch!==cloudEpoch)return;
    cloudStops.push(cloudApi.watchRole(user.email,roleNow=>{
      if(epoch===cloudEpoch&&roleNow!==cloudRole){
        recordRole(roleNow);
        beginCloudSession(user);
      }
    },e=>{if(epoch===cloudEpoch)listenerError(e)}));
    cloudStops.push(cloudApi.watch(role,r=>{if(epoch===cloudEpoch)receivedRemote(r)},e=>{if(epoch===cloudEpoch)listenerError(e)}));
    if(isAdmin()) cloudStops.push(cloudApi.watchBackup(info=>{if(epoch===cloudEpoch)useBackupInfo(info)},e=>{if(epoch===cloudEpoch)listenerError(e)}));
    render();scheduleCloud();
  } catch(e) {
    if(epoch!==cloudEpoch)return;
    // Offline access is only possible for an administrator whose same Firebase UID
    // previously loaded a verified local copy on this device.
    const cache=safeLocal(cacheKey()), outbox=safeLocal(pendingKey());
    const offlineAdmin=cloudRole!=="viewer" && safeLocal(roleKey())!=="readonly" &&
      (cache?.role==="admin" || outbox?.role==="admin");
    if(!navigator.onLine && user.emailVerified && offlineAdmin) {
      cloudRole="admin";cloudPhase="ready";onlineSession=false;
      applyCloudState(cache?.state?cache:null,true);
      if(outbox?.state){db={...validate(outbox.state),revision:outbox.state.revision,changed:outbox.state.changed};baseRevision=outbox.base??null;pendingState=true;firstRun=false;backupSeed=outbox.backupSeed||null;current=keys().at(-1)||now;year=current.slice(0,4);}
      conf=safeLocal(confKey())||{};cloudMessage="Brez povezave. Spremembe se shranjujejo na tej napravi.";render();
    } else {cloudRole=null;cloudPhase="error";cloudMessage=cloudError(e);render();}
  }
}
async function startCloud() {
  try {
    const mod=await import("./firebase-cloud.js");
    cloudApi=mod.cloud;
    cloudApi.onUser(beginCloudSession);
  }catch(e){cloudPhase="error";cloudMessage="Firebase se ni naložil. Preveri povezavo in osveži aplikacijo.";render();}
}
function cloudGate() {
  const active=cloudPhase==="ready";
  document.querySelector("header nav").hidden=!active||firstRun;
  $("backup").hidden=!active||cloudRole!=="admin";
  $("account").hidden=!account;
  $("account").textContent=cloudRole==="admin"?"Admin · odjava":cloudRole==="viewer"?"Pregled · odjava":"Odjava";
  $("account").title=account?.email||"Odjava";
  if(active) return false;
  document.querySelector("nav").innerHTML="";
  $("notice").innerHTML="";
  $("status").hidden=true;$("save").textContent="";
  $("app").innerHTML='<section class="box authbox"><img src="icon-192.png" width="72" height="72" alt="Matavun"><h1>Matavun</h1><p>Hišni obračuni · zasebni dostop</p>'+
    (cloudPhase==="loading"?'<p>Preverjam prijavo …</p>':cloudPhase==="signedout"?'<p>Prijavi se z dovoljenim Google računom.</p><button class="primary" id="auth-login">Prijava z Googlom</button>': '<p class="notice">'+esc(cloudMessage)+'</p>'+(account?'<button id="auth-retry">Preveri dostop znova</button>':'<button id="auth-login" class="primary">Prijava z Googlom</button>'))+
    (account?'<p class="hint">'+esc(account.email)+'</p>':'')+'</section>';
  return true;
}
function migrationPanel() {
  const old=load();
  let n=old?new Set([...Object.keys(old.rows||{}),...Object.keys(old.drafts||{})]).size:0;
  return '<section class="box"><h2>Prva nastavitev centralnega arhiva</h2><p>Firestore še nima podatkov. Izberi vir. Obstoječi lokalni arhiv ostane nedotaknjen.</p>'+
    (n?'<div class="notice">Na tej napravi je najdenih '+n+' obračunskih obdobij.</div><div class="tabs"><button class="primary" id="migrate-local">Prenesi obstoječi lokalni arhiv</button><button id="legacy-export">Shrani stari arhiv (JSON)</button></div>':'<p>Na tej napravi ni prejšnjega lokalnega arhiva.</p>')+
    '<div class="tabs"><button id="import">Uvozi JSON</button><button id="open-backup">Varnostne kopije / obnovitev iz Googla</button><button id="start">Začni brez arhiva</button></div></section>';
}
function cloudNotice() {
  if(!isAdmin()) return "";
  if(cloudConflict) return '<div class="notice"><b>Konflikt pri sinhronizaciji</b><p>'+esc(cloudMessage||"Oblak ima novejše podatke. Lokalna različica je ohranjena.")+'</p><div class="tabs"><button id="export">Shrani lokalni JSON</button><button id="reload-cloud">Naloži stanje iz Firestore</button></div></div>';
  if(cloudMessage) return '<div class="notice">'+esc(cloudMessage)+'</div>';
  return "";
}
function cloudStatus() {
  if(cloudPhase!=="ready") return;
  $("status").hidden=false;
  $("status").disabled=cloudRole!=="admin";
  let good=onlineSession&&!pendingState&&!cloudConflict&&!firstRun;
  $("status").className="status"+(good?" ok":"");
  $("status").textContent=cloudConflict?"Firestore · konflikt":cloudJob?"Firestore · sinhroniziram …":!navigator.onLine||!onlineSession?"Firestore · brez povezave":pendingState?"Firestore · čaka na prenos":firstRun?"Firestore · čaka prvi uvoz":"Firestore · sinhronizirano";
  $("save").textContent=cloudRole==="viewer"?"Samo za branje":pendingState?"Lokalne spremembe so ohranjene":db.changed?"Shranjeno · "+new Date(db.changed).toLocaleString("sl-SI"):"";
  if($("detail")) $("detail").textContent=detail;
}
function membersPanel() {
  return '<section class="box"><div class="row"><h2>Uporabniki</h2><button id="members-refresh">Osveži seznam</button></div><p>Pregledovalci se prijavijo s svojim Googlovim računom. Vidijo samo potrjene obračune. Administratorja ni mogoče odstraniti v aplikaciji.</p>'+
    (members?'<div>'+members.map(m=>'<div class="row member"><span>'+esc(m.email)+' <small>'+ (m.role==="admin"?"Administrator":"Pregledovalec")+'</small></span>'+(m.role==="viewer"?'<button data-remove-viewer="'+esc(m.email)+'">Odstrani</button>':'')+'</div>').join("")+'</div>':'<p class="hint">Klikni Osveži seznam.</p>')+
    '<label>Google e-naslov pregledovalca<input type="email" id="viewer-email" placeholder="ime@gmail.com"></label><button class="primary" id="viewer-add">Dodaj pregledovalca</button><p class="hint">'+esc(membersMessage)+'</p></section>';
}
async function refreshMembers() {
  if(!isAdmin()||!onlineSession)return toast("Za urejanje uporabnikov potrebuješ povezavo.");
  const epoch=cloudEpoch;
  try{const list=await cloudApi.listViewers();if(epoch!==cloudEpoch)return;members=list;membersMessage="";if(tab===SETTINGS)render();}catch(e){if(epoch===cloudEpoch){membersMessage=cloudError(e);if(tab===SETTINGS)render();}}
}
// Compare the source file with an independent server read, not the local cache.
function canonicalArchive(value) {
  if(Array.isArray(value)) return value.map(canonicalArchive);
  if(value && typeof value==="object") return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonicalArchive(value[key])]));
  return value;
}
async function verifyImport(file) {
  if(!isAdmin()||!onlineSession||pendingState||cloudJob||cloudConflict) return toast("Najprej počakaj, da je Firestore sinhroniziran.");
  const epoch=cloudEpoch;
  try {
    if(!file || file.size>5000000) throw Error("Izberi veljaven JSON arhiv do 5 MB.");
    const source=validate(JSON.parse(await file.text()));
    const remote=await cloudApi.read("admin");
    if(epoch!==cloudEpoch)return;
    if(!remote)throw Error("Centralni arhiv še ne obstaja.");
    const actual=validate(remote.state),same=(a,b)=>JSON.stringify(canonicalArchive(a))===JSON.stringify(canonicalArchive(b));
    let mismatches=[];
    const ids=[...new Set([...Object.keys(source.rows),...Object.keys(source.drafts),...Object.keys(actual.rows),...Object.keys(actual.drafts)])].sort();
    for(const k of ids) if(!same(source.rows[k]??null,actual.rows[k]??null)||!same(source.drafts[k]??null,actual.drafts[k]??null))mismatches.push(k);
    const namesOk=same(source.names,actual.names);
    verifyResult= !mismatches.length&&namesOk
      ? "PREVERJENO: vseh "+ids.length+" obdobij, oba naziva gospodinjstev ter vsi podatki in podrobnosti so identični izbrani datoteki JSON. Brano neposredno iz Firestore."
      : "RAZLIKA: "+mismatches.length+" obdobij se ne ujema"+(mismatches.length?": "+mismatches.join(", "):".")+(namesOk?"":" Tudi imeni gospodinjstev se razlikujeta.");
    render();toast(verifyResult.split(":")[0]);
  }catch(e){if(epoch===cloudEpoch){verifyResult="Preverjanje ni uspelo: "+cloudError(e);render();}}
}
async function cloudClick(b) {
  const id=b.id;
  if(id==="verify-import"&&isAdmin()){const input=document.createElement("input");input.type="file";input.accept=".json,application/json";input.onchange=()=>verifyImport(input.files?.[0]);input.click();return true;}
  if(id==="auth-login") {
    if(!cloudApi){location.reload();return true}
    try{b.disabled=true;await cloudApi.login()}catch(e){cloudMessage=cloudError(e);cloudPhase=account?"error":"signedout";render();toast(cloudMessage)}finally{b.disabled=false}
    return true;
  }
  if(id==="auth-retry") {if(account)beginCloudSession(account);else location.reload();return true;}
  if(id==="account") {
    if(busy||cloudJob){toast("Počakaj do konca prenosa.");return true}
    if(pendingState&&!confirm("Spremembe še niso v Firestore. Lokalno bodo ostale do ponovne prijave. Odjava?"))return true;
    try{await cloudApi.logout()}catch(e){toast(cloudError(e))}return true;
  }
  if(id==="reload-cloud"&&isAdmin()) {
    if(!confirm("Naložim trenutno stanje iz Firestore? Pred nadaljevanjem shrani lokalni JSON."))return true;
    const epoch=cloudEpoch;
    try{const remote=await cloudApi.read("admin");if(epoch!==cloudEpoch)return true;
      const item=safeLocal(pendingKey());if(item)localPut(pendingKey()+".recover."+Date.now(),item);
      localStorage.removeItem(pendingKey());pendingState=false;cloudConflict=null;backupSeed=null;cloudMessage="";applyCloudState(remote,true);render();
    }catch(e){toast(cloudError(e))}
    return true;
  }
  if(id==="migrate-local"&&canWrite()&&firstRun) {
    const old=load();if(!old){toast("Ni lokalnega arhiva.");return true}
    const legacy=safeLocal(storeKey+".sync");
    install(old,null,legacy?.client?legacy:null);
    return true;
  }
  if(id==="legacy-export"&&isAdmin()){const old=load();if(old)download("Matavun-stari-arhiv.json",JSON.stringify(old));else toast("Na tej napravi ni prejšnjega arhiva.");return true}
  if(id==="migration-back"&&isAdmin()){tab=HOME;render();return true;}
  if(id==="open-backup"&&isAdmin()){go(SETTINGS);return true;}
  if(id==="members-refresh"&&isAdmin()){await refreshMembers();return true;}
  if(id==="viewer-add"&&isAdmin()){
    const email=$("viewer-email")?.value.trim();
    if(!email||!/^\S+@\S+\.\S+$/.test(email)||email.includes("/")||email===account.email){toast("Vpiši veljaven Google e-naslov druge osebe.");return true;}
    try{await cloudApi.addViewer(email);await refreshMembers();toast("Pregledovalec je dodan.")}catch(e){toast(cloudError(e))}
    return true;
  }
  if(b.dataset.removeViewer&&isAdmin()){
    if(confirm("Odstranim dostop za "+b.dataset.removeViewer+"?"))try{await cloudApi.removeViewer(b.dataset.removeViewer);await refreshMembers()}catch(e){toast(cloudError(e))}
    return true;
  }
  if(id==="paid-toggle"&&canWrite()&&db.rows[current]){
    const previous=db.rows[current];
    db.rows[current]={...previous,paymentStatus:previous.paymentStatus==="paid"?"confirmed":"paid"};
    if(!persist()) db.rows[current]=previous;
    render();
    return true;
  }
  return false;
}
window.addEventListener("online",()=>{if(account&&cloudApi)beginCloudSession(account);else if(!cloudApi)location.reload()});
window.addEventListener("offline",()=>{onlineSession=false;updateStatus()});
