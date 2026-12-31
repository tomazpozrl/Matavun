// Preferences stay in this browser, scoped to the signed-in user.
const localKey = name => storeKey+".preferences."+account.uid+"."+name;
function preference(name){
  return safeLocal(localKey(name));
}
function remember(name,value){
  if(!isAdmin())return false;
  try{
    if(value===null) localStorage.removeItem(localKey(name));
    else localPut(localKey(name),value);
    return true;
  }catch{
    toast("Brskalnik ni shranil nastavitve.");
    return false;
  }
}
const systemDark=matchMedia("(prefers-color-scheme: dark)");
function applyTheme(){
  const mode=account?preference("theme"):null;
  document.documentElement.classList.toggle("dark",mode==="dark"||(!mode&&systemDark.matches));
}
systemDark.addEventListener("change",applyTheme);
function personalControls(){
  const layout=preference("layout")||{};
  return `<details class="personal"><summary>Prilagodi prikaz</summary>
    ${selectControl("theme","Videz",[["auto","Samodejno"],["light","Svetlo"],["dark","Temno"]],preference("theme")||"auto")}
    <div class="tabs">${[["costs","Stroški"],["usage","Poraba"],["split","Razdelitev"],["payment","Nakazilo"]].map(([key,label])=>
      `<label><input type="checkbox" data-layout="${key}" ${layout[key]===false?"":"checked"}>${label}</label>`).join("")}</div>
    <small>Izbira velja v tem brskalniku.</small></details>`;
}
function costBreakdown(k,r){
  const values=r.services;
  if(!values?.length || !finite(r.cost?.[0]))return "";
  return `<section class="box breakdown"><div class="row"><h2>Stroški po storitvah</h2>
    ${selectControl("breakdown-scope","Prikaz",[["0","Hiša"],["1",db.names[0]],["2",db.names[1]]],"0")}</div>
    <div id="service-bars" data-month="${k}">${serviceBars(r,0)}</div></section>`;
}
function serviceBars(r,scope){
  const total=r.cost[scope];
  return service.map((label,i)=>{
    const amount=r.services[i]?.[scope];
    const share=ratio(amount,total);
    return `<button class="service-bar" data-tab="2" data-k="${lastConfirmed()}">
      <span>${label}</span><b>${money(amount)}</b>
      <span class="track"><i style="width:${finite(share)?Math.max(0,Math.min(100,100*share)):0}%"></i></span>
      <small>${finite(share)?percent(100*share):"—"}</small></button>`;
  }).join("");
}
function annualBudget(key,total,projection){
  if(!isAdmin())return "";
  const amount=preference(key);
  const remaining=amount-total;
  return `<div class="budget" data-key="${key}">
    <div class="row"><label>Letni proračun (€)<input id="budget" inputmode="decimal" value="${finite(amount)?amount:""}"></label>
    <button id="save-budget">Shrani</button>${amount?'<button id="clear-budget">Odstrani</button>':""}</div>
    <small>Za izbrano leto in gospodinjstvo v tem brskalniku.</small>
    ${amount?`<progress max="${amount}" value="${total}"></progress>
    <b>Porabljeno ${percent(total/amount*100)} · ${remaining<0?"Presežek":"Preostanek"} ${euro(Math.abs(remaining))}</b>
    <p>${finite(projection)?"Odstopanje napovedi od načrta "+(projection>amount?"+":"")+euro(projection-amount):"Za letno napoved ni dovolj primerljivih podatkov."}</p>`:""}</div>`;
}

const seasons=[["winter","Zima · dec–feb"],["summer","Poletje · jun–avg"],["other","Prehodno · mar–maj, sep–nov"]];
const factorKeys=["fixed","hot","heat"];
function seasonPanel(){
  const m=Number(current.slice(5));
  const suggested=m===12||m<=2?"winter":m>=6&&m<=8?"summer":"other";
  return `<div class="season">${selectControl("season","Sezonska predloga",seasons,suggested)}
    <div id="preset-info">${presetInfo(suggested)}</div>
    <div class="tabs"><button id="save-season">Shrani vpisane deleže</button>
    <button id="use-season">Uporabi predlogo</button></div></div>`;
}
function presetInfo(id){
  const values=preference("season."+id);
  return values?values.map(percent).join(" / "):"V tem brskalniku še ni shranjenih deležev.";
}
function seasonalAction(save){
  if(!canWrite()||db.rows[current])return;
  const key="season."+$("season").value;
  const values=save?factorKeys.map(id=>num(document.querySelector('[data-field="'+id+'"]').value)):preference(key);
  if(!values)return toast("Najprej shrani deleže za to obdobje.");
  if(values.length!==3||!values.every(valid)||Math.abs(add(values)-100)>1e-7)return toast("Vsota deležev mora biti 100 %.");
  if(save){
    if(remember(key,values)) $("preset-info").textContent=presetInfo($("season").value);
    return;
  }
  const old=db.drafts[current];
  db.drafts[current]={...draft(current),fixed:values[0],hot:values[1],heat:values[2]};
  if(!persist()){
    if(old)db.drafts[current]=old;
    else delete db.drafts[current];
    return;
  }
  render();
  toast("Deleži so vpisani v osnutek.");
}

function archiveView(){
  const years=[...new Set(keys().reverse().map(k=>k.slice(0,4)))];
  return `<section class="box"><div class="analysis-controls">
    <label>Poišči mesec ali znesek<input type="search" id="archive-query" placeholder="npr. marec ali 2025-03"></label>
    ${selectControl("archive-year","Leto",[["","Vsa leta"],...years.map(y=>[y,y])],"")}
    ${selectControl("archive-status","Stanje",[["","Vsa stanja"],["draft","Osnutek"],["confirmed","Potrjeno"],["paid","Plačano"]],"")}
    </div><div id="archive-results">${archiveResults(keys().reverse())}</div></section>`;
}
function filteredMonths(){
  const query=$("archive-query").value.trim().toLowerCase().replaceAll(".",",");
  const status=$("archive-status").value;
  return keys().reverse().filter(k=>{
    const r=db.rows[k];
    const state=!r?"draft":r.paymentStatus==="paid"?"paid":"confirmed";
    if(!k.startsWith($("archive-year").value)||status&&status!==state)return false;
    if(!query)return true;
    const amounts=(row(k).cost||[]).map(money).join(" ").replaceAll(".","");
    return (month(k)+" "+k+" "+amounts).toLowerCase().includes(query);
  });
}

async function shareReport(){
  const report=document.querySelector(".print-report").cloneNode(true);
  report.querySelectorAll(".card-label").forEach(el=>el.remove());
  report.querySelectorAll("tr").forEach(tr=>{
    tr.textContent=Array.from(tr.cells,td=>td.textContent.trim()).join(" · ")+"\n";
  });
  report.querySelectorAll("br").forEach(el=>el.replaceWith("\n"));
  report.querySelectorAll("h2,h3,p,div,strong,b,table").forEach(el=>el.after("\n"));
  const text=report.textContent.replace(/\n\s*/g,"\n").trim();
  const period=plus.reportKind==="year"?plus.reportYear:plus.reportMonth;
  const title="Matavun · "+period;
  try{
    if(navigator.share){await navigator.share({title,text});return;}
    await navigator.clipboard.writeText(text);
    toast("Poročilo je kopirano. Prilepi ga v sporočilo.");
  }catch(e){
    if(e.name!=="AbortError")download("Matavun-"+period+".txt",text,"text/plain;charset=utf-8");
  }
}

function efficiencyPanel(ks){
  const area=preference("heated-area");
  const rows=[];
  for(const k of ks){
    const r=db.rows[k];
    const delivered=sumKnown(safeMetric(r,7),safeMetric(r,8));
    const input=energyParts(r).heat;
    if(!(input>0)||!finite(delivered))continue;
    const cost=ratio(billComponents(r)?.variable,r.total);
    rows.push({k,input,delivered,cost:finite(cost)?cost*input:null});
  }
  const output=add(rows.map(x=>x.delivered));
  const electricity=add(rows.map(x=>x.input));
  const cost=rows.length&&rows.every(x=>finite(x.cost))?add(rows.map(x=>x.cost)):null;
  return plusSection("Učinkovitost ogrevanja",
    `<div class="plus-grid">
      ${plusCard("Toplota prostorov",qty(output),rows.length+" primerljivih obdobij")}
      ${plusCard("Ocenjeno razmerje",fmt(ratio(output,electricity),2,2),"kWh toplote / kWh elektrike")}
      ${plusCard("Ogrevanje na m²",euro(ratio(cost,area)),"Variabilni strošek za izbrana obdobja")}
    </div>
    <div class="row"><label>Ogrevana površina (m²)<input id="heated-area" inputmode="decimal" value="${finite(area)?area:""}"></label>
    <button id="save-area">Shrani na napravi</button></div>
    <details><summary>Razmerje po mesecih</summary>${table(["Mesec","Toplota","Elektrika za ogrevanje","Razmerje"],rows.map(x=>
      [action(month(x.k),0,x.k,"link"),qty(x.delivered),qty(x.input),fmt(x.delivered/x.input,2,2)]))}</details>`,
    "Vsoto obeh števcev ogrevanja delimo z elektriko po faktorju ogrevanja. Skupni števec garaže in TČ omogoča le približek. Upoštevamo obdobja z obema meritvama in pozitivno porabo elektrike.");
}

function weatherWarnings(paired){
  return paired.flatMap(x=>{
    const comparable=paired.filter(y=>y.k<x.k&&Math.abs(y.mean-x.mean)<=2);
    const typical=med(comparable.map(y=>y.perDay));
    if(comparable.length<3||!(typical>0)||x.perDay<=typical*1.35)return [];
    return [`<div class="plus-alert">${action(month(x.k),0,x.k,"link")} · ${qty(x.perDay,"kWh/dan")} pri ${qty(x.mean,"°C",1)}.
      Poraba presega mediano ${comparable.length} prejšnjih obdobij pri podobni temperaturi (±2 °C) za ${changeLabel(x.perDay,typical)}.</div>`];
  }).join("");
}
function extraAlerts(k,r,alert){
  if(!db.rows[k]){
    const missing=["e","water","waste","tel"].map((id,i)=>valid(num(db.drafts[k]?.[id]))?null:service[i]).filter(Boolean);
    if(missing.length)alert("warn","Manjkajo računi",missing.join(", "),2);
    return;
  }
  const p=paymentInfo(r);
  if(p.expected>0 && !finite(p.actual) && r.paymentStatus!=="paid")
    alert("warn","Nakazilo ni evidentirano","Preveri evidenco za "+db.names[p.idx-1]+".",PLUS.payments);
  if(finite(p.balance)&&Math.abs(p.balance)>=0.01)
    alert("warn","Razlika pri nakazilu","Obračunano minus nakazano · "+euro(p.balance),PLUS.payments);
  const previous=shift(k,-1);
  const rate=key=>ratio(billComponents(db.rows[key])?.variable,db.rows[key]?.total);
  if(!db.rows[previous])return;
  const before=rate(previous),after=rate(k);
  if(Math.abs(deltaPct(after,before))>=10)
    alert("warn","Sprememba variabilne cene elektrike",perKwh(before)+" → "+perKwh(after)+" ("+changeLabel(after,before)+")",2);
}

function simulator(){
  const months=monthChoices().filter(([k])=>{
    const r=db.rows[k];
    return r.cost?.length===3 && r.services?.length===4 &&
      r.services.every(v=>v?.length===3 && v.every(finite));
  });
  if(!months.length)return plusSection("Simulator prihrankov","Za simulacijo potrebuješ potrjen obračun z delitvijo vseh štirih storitev.");
  return plusSection("Simulator prihrankov",
    `<div id="simulator">${selectControl("sim-month","Izhodiščni obračun",months,months[0][0])}
    <div id="sim-fields">${scenarioFields(db.rows[months[0][0]])}</div>
    <div id="sim-result" aria-live="polite"></div><button id="sim-reset">Ponastavi</button></div>`,
    "Vpiši spremembe v odstotkih. Negativna vrednost pomeni znižanje. Izračun velja za en mesec in se ne shrani.");
}
function scenarioFields(r){
  const detailed=billComponents(r)&&r.total>0&&finite(safeMetric(r,2))&&r.factors?.length===3&&
    r.factors.every(valid)&&[3,5,6,7,8].every(i=>finite(safeMetric(r,i)));
  const fields=[detailed?"Cena variabilne elektrike":"Račun za elektriko",...service.slice(1)];
  if(detailed)fields.push("Poraba TČ");
  const control=(name,label,value)=>`<label>${label} (%)<input type="number" step="any" data-sim="${name}" value="${value}"></label>`;
  return `<div class="analysis-controls">${fields.map((label,i)=>control(i,label,0)).join("")}</div>`+
    (detailed?'<h3>Deleži TČ</h3><div class="analysis-controls">'+["Fiksno","Topla voda","Ogrevanje"].map((label,i)=>control("f"+i,label,r.factors[i])).join("")+'</div>':
    '<p class="hint">Pri tem obračunu lahko spreminjaš skupne cene storitev po arhivskih deležih. Za simulacijo TČ manjkajo podrobne postavke.</p>');
}
function scenarioTotals(r,changes,factors){
  const totals=[0,0,0];
  for(let i=0;i<4;i++){
    const [gross,first]=r.services[i];
    let price=cents(gross/100*(1+changes[i]/100));
    let part=cents(first/100*(1+changes[i]/100));
    if(i===0&&factors){
      const [, ,pump,direct,,a,b,c,h]=r.usage;
      const next=pump*(1+changes[4]/100);
      const [fixed,hot,heat]=factors;
      if((next*hot && !a&&!b) || (next*heat && !c&&!h))throw Error("Za izbrane deleže manjka poraba vode ali ogrevanja.");
      const share=direct+next*(fixed/2+hot*a/(a+b||1)+heat*c/(c+h||1))/100;
      const rate=billComponents(r).variable/r.total;
      const newRate=rate*(1+changes[0]/100);
      // Preserve confirmed rounding by adding only the change in variable costs.
      const [oldFixed,oldHot,oldHeat]=r.factors;
      const original=direct+pump*(oldFixed/2+oldHot*a/(a+b||1)+oldHeat*c/(c+h||1))/100;
      price=gross+cents((r.total-pump+next)*newRate)-cents(r.total*rate);
      part=first+cents(share*newRate)-cents(original*rate);
    }
    if(price<0||part<0||part>price)throw Error("Preveri zneske in deleže izhodiščnega obračuna.");
    totals[0]+=price;
    totals[1]+=part;
    totals[2]+=price-part;
  }
  return totals;
}
function updateSimulation(reset=false){
  const r=db.rows[$("sim-month").value];
  if(reset)$("sim-fields").innerHTML=scenarioFields(r);
  const result=$("sim-result");
  try{
    const values=[...$("sim-fields").querySelectorAll("input")].map(el=>num(el.value));
    const changes=values.slice(0,5);
    const factors=values.length===8?values.slice(5):null;
    if(changes.some(v=>!finite(v)||v< -100||v>1000))throw Error("Spremembe morajo biti med −100 in 1000 %.");
    if(factors&&(!factors.every(valid)||Math.abs(add(factors)-100)>1e-7))throw Error("Deleži TČ morajo skupaj znašati 100 %.");
    const totals=scenarioTotals(r,changes,factors);
    result.innerHTML=table(["Obračun","Prej","Po spremembi","Prihranek"],["Hiša",...names()].map((name,i)=>
      [name,money(r.cost[i]),money(totals[i]),money(r.cost[i]-totals[i])]));
  }catch(e){result.textContent=e.message;}
}

function localAction(id){
  switch(id){
    case "share-report": shareReport();break;
    case "save-season": seasonalAction(true);break;
    case "use-season": seasonalAction(false);break;
    case "sim-reset": updateSimulation(true);break;
    case "save-budget":
    case "clear-budget":
    case "save-area":{
      const area=id==="save-area";
      const field=area?$("heated-area"):$("budget");
      const key=area?"heated-area":field.closest(".budget").dataset.key;
      const value=id==="clear-budget"?null:num(field.value);
      if(value!==null&&(!valid(value)||value<0.01)){
        toast("Vpiši pozitivno vrednost najmanj 0,01.");
        break;
      }
      if(remember(key,value===null?null:cents(value)/100)){
        render();
        $(field.id).scrollIntoView({block:"center"});
      }
      break;
    }
    default:return false;
  }
  return true;
}
function localChange(t){
  if(t.id==="theme" && remember("theme",t.value==="auto"?null:t.value)) applyTheme();
  if(t.dataset.layout){
    const prefs={...preference("layout"),[t.dataset.layout]:t.checked};
    if(remember("layout",prefs)){
      render();
      document.querySelector(".personal").open=true;
      document.querySelector('[data-layout="'+t.dataset.layout+'"]').focus({preventScroll:true});
    }
  }
  if(t.id==="season")$("preset-info").textContent=presetInfo(t.value);
  if(t.id==="breakdown-scope"){
    const bars=$("service-bars");
    bars.innerHTML=serviceBars(db.rows[bars.dataset.month],Number(t.value));
  }
  if(t.id==="sim-month")updateSimulation(true);
  if(t.id==="archive-status"||t.id==="archive-year")$("archive-results").innerHTML=archiveResults(filteredMonths());
}
function previewBar(e){
  const button=e.target.closest(".cost-bars button,.analysis-col");
  if(!button)return;
  const chart=button.closest(".chart-overflow,.cost-bars");
  chart.previousElementSibling.textContent=button.title;
}
document.addEventListener("pointerover",previewBar);
document.addEventListener("click",previewBar);
document.addEventListener("focusin",previewBar);
