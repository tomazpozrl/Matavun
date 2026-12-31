// Run with node --test obracun.test.cjs (Playwright and Chromium).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

test("Obračun, lokalno shranjevanje in prikaz", async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const page = await browser.newPage({serviceWorkers:"block"});
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("dialog", dialog => dialog.accept());
  page.setDefaultTimeout(3500);
  const html = fs.readFileSync(path.join(__dirname,"index.html"),"utf8")
    .replace("startCloud();", `
      account={uid:"review",email:"test@example.com"};
      cloudPhase="ready";
      cloudRole="admin";
      db=demoData();
      recoverPending(null);
      current=lastConfirmed();
      render();
    `);
  await page.route("**/*",route=>{
    const url = new URL(route.request().url());
    if(url.hostname!=="localhost") return route.abort();
    if(["/cloud-ui.js","/local-tools.js","/appearance.css"].includes(url.pathname))
      return route.fulfill({path:path.join(__dirname,url.pathname.slice(1))});
    if(url.pathname==="/") return route.fulfill({contentType:"text/html",body:html});
    return route.abort();
  });
  await page.goto("http://localhost/");
  assert.deepEqual(errors,[]);
  const result = await page.evaluate(()=>{
    const input={...defaults,date:"2026-01-10",e:100,variable:100,high:0,vatUse:0,
      water:25,wUsed:15,wFixed:10,waste:30,tel:20,subscription:20};
    [70,30,1,20,3,1,1,1,1].forEach((value,i)=>{
      input["r"+i]=value;
      input["start"+i]=0;
    });
    const check=compute(input);
    const zero={...input,e:0,variable:0,r0:0,r1:0,r2:0,r3:0};
    return {
      total:check.cost,
      exact:check.services[0],
      zero:compute(zero).services[0],
      invalid:stageFor(compute({...input,start1:""})),
      date:stageFor(compute({...input,date:"2026-02-31"})),
      replacement:compute({...input,start1:300,override1:30}).cost,
      rollover:shift("2025-12",1),
      mismatch:compute({...input,water:29}).cost??null,
      input
    };
  });
  assert.deepEqual(result.total,[17500,5050,12450]);
  assert.deepEqual(result.exact,[10000,2050,7950]);
  assert.deepEqual(result.zero,[0,0,0]);
  assert.deepEqual(result.replacement,result.total);
  assert.equal(result.invalid,0);
  assert.equal(result.date,0);
  assert.equal(result.mismatch,null);
  assert.equal(result.rollover,"2026-01");
  for(const width of [320,360,390,768,900,1280]){
    await page.setViewportSize({width,height:844});
    for(const view of ["HOME","PLUS.wizard","0","1","2","3","4","5","6","7","8","9","10","11","12","13"]){
      await page.evaluate(`go(${view},${["1","2","PLUS.wizard"].includes(view)?"nextPeriod()":"lastConfirmed()"})`);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width,view);
      const issues=await page.evaluate(mobile=>{
        const failures=[];
        for(const table of document.querySelectorAll("#app table")){
          const row=table.querySelector("tbody tr");
          if(!row || !row.offsetWidth) continue;
          if(getComputedStyle(row).display!==(mobile?"grid":"table-row"))
            failures.push("Napačna postavitev "+row.innerText.slice(0,40));
          if(!mobile) continue;
          const elements=[table.parentElement,...table.querySelectorAll("tbody tr,tfoot tr,td")];
          const clipped=elements.find(el=>el.clientWidth && el.scrollWidth>el.clientWidth+1);
          if(clipped) failures.push("Preširok element "+clipped.innerText.slice(0,60));
          if(!row.querySelector("td:nth-child(2) .card-label")?.offsetHeight)
            failures.push("Manjka oznaka podatka");
        }
        return failures;
      },width<=900);
      assert.deepEqual(issues,[],width+" px, pogled "+view+" "+issues.join(", "));
    }
  }
  await page.evaluate(()=>{
    db.rows[confirmedKeys()[0]].paymentHousehold=2;
    go(PLUS.payments,lastConfirmed());
  });
  await page.selectOption("#plus-payScope","2");
  assert.equal(await page.inputValue("#payment-household"),"2");
  assert.equal(await page.inputValue("#plus-payMonth"),await page.evaluate(()=>confirmedKeys()[0]));
  await page.evaluate(()=>{
    delete db.rows[confirmedKeys()[0]].paymentHousehold;
    go(PLUS.payments,lastConfirmed());
  });
  await page.selectOption("#plus-payScope","2");
  assert.equal(await page.locator("#payment-household").count(),0);
  await page.evaluate(()=>go(HOME));
  await page.click(".launch");
  await page.fill('[data-field="date"]',result.input.date);
  await page.reload();
  await page.click(".launch");
  assert.equal(await page.inputValue('[data-field="date"]'),result.input.date);
  for(const [field,value] of Object.entries(result.input)){
    if(/^(r|start)\d$/.test(field)) await page.fill(`[data-field="${field}"]`,String(value));
  }
  await page.click(".step-actions .primary");
  await page.click(".step-actions .primary");
  for(const field of ["e","variable","high","vatUse","water","wUsed","wFixed","waste","tel","subscription"]){
    await page.fill(`[data-field="${field}"]`,String(result.input[field]));
  }
  await page.click(".step-actions .primary");
  await page.click("#close");
  await page.waitForSelector('.tabs [data-tab="12"]');
  await page.reload();
  assert.deepEqual(await page.evaluate(()=>db.rows[lastConfirmed()].cost),result.total);
  await page.evaluate(()=>go(PLUS.reports,lastConfirmed()));
  assert.match(await page.innerText(".print-report"),/175,00/);
  const pdf = await page.pdf({format:"A4"});
  assert.equal(pdf.toString("latin1").match(/\/Type \/Page\b/g).length,1);
  await page.evaluate(()=>{
    go(SETTINGS);
    Storage.prototype.setItem=()=>{throw Error("test")};
  });
  await page.fill("#name0","Test");
  await page.click("#names");
  await page.waitForFunction(()=>$("toast").textContent.includes("ni shranjena"));
  assert.equal(await page.evaluate(()=>db.names[0]),"Stanovanje A");
  await page.evaluate(()=>go(PLUS.wizard,nextPeriod()));
  await page.fill('[data-field="r0"]',"222");
  assert.equal(await page.inputValue('[data-field="r0"]'),"");
  assert.equal(await page.evaluate(()=>db.drafts[current]??null),null);
  await page.reload();
  await page.evaluate(()=>go(PLUS.pump,lastConfirmed()));
  assert.match(await page.innerText("#app"),/Variabilni stroški TČ/);
  const before=await page.evaluate(()=>JSON.stringify(db));
  await page.evaluate(()=>go(HOME));
  await page.click(".personal summary");
  await page.selectOption("#theme","dark");
  await page.uncheck('[data-layout="usage"]');
  await page.reload();
  assert.equal(await page.evaluate(()=>document.documentElement.classList.contains("dark")),true);
  assert.equal(await page.isVisible(".measurements"),false);
  await page.selectOption("#breakdown-scope","1");
  assert.match(await page.innerText("#service-bars"),/20,50/);
  await page.evaluate(()=>go(6));
  const latest=await page.evaluate(()=>lastConfirmed());
  await page.fill("#archive-query",latest);
  assert.equal(await page.locator("#archive-results tbody tr").count(),1);
  await page.selectOption("#archive-status","draft");
  assert.match(await page.innerText("#archive-results"),/Ni zadetkov/);
  await page.evaluate(()=>go(4));
  await page.selectOption("#stats-year",latest.slice(0,4));
  await page.fill("#budget","3000,25");
  await page.click("#save-budget");
  assert.equal(await page.inputValue("#budget"),"3000.25");
  await page.selectOption("#stats-scope","1");
  assert.equal(await page.inputValue("#budget"),"");
  await page.evaluate(()=>go(PLUS.forecast));
  assert.match(await page.innerText("#sim-result"),/175,00/);
  await page.fill('[data-sim="0"]',"-10");
  assert.match(await page.innerText("#sim-result"),/165,00/);
  await page.fill('[data-sim="f0"]',"20");
  assert.match(await page.innerText("#sim-result"),/100 %/);
  await page.click("#sim-reset");
  await page.fill('[data-sim="4"]',"-100");
  assert.match(await page.innerText("#sim-result"),/174,00/);
  await page.evaluate(()=>go(PLUS.pump));
  const bar=page.locator(".analysis-col").first();
  await bar.click();
  assert.equal(await page.locator(".bar-label").first().innerText(),await bar.getAttribute("title"));
  await page.fill("#heated-area","125");
  await page.click("#save-area");
  assert.equal(await page.inputValue("#heated-area"),"125");
  assert.equal(await page.evaluate(()=>weatherWarnings([1,2,3,4].map(k=>({k:"2025-0"+k,mean:10,perDay:k===4?20:10}))).length>0),true);
  await page.evaluate(()=>go(PLUS.alerts,lastConfirmed()));
  await page.click('.plus-alert [data-tab="11"]');
  assert.equal(await page.inputValue("#plus-payMonth"),latest);
  await page.evaluate(()=>go(PLUS.wizard,nextPeriod()));
  await page.click('[data-step="1"]');
  await page.click("#save-season");
  assert.equal(await page.evaluate(()=>JSON.stringify(db)),before);
  await page.fill('[data-field="fixed"]',"15");
  await page.click("#use-season");
  assert.equal(await page.inputValue('[data-field="fixed"]'),"25");
  assert.equal(await page.evaluate(()=>anomalies(current,row(current)).some(a=>a.title==="Manjkajo računi")),true);
  await page.evaluate(()=>{
    go(PLUS.reports,lastConfirmed());
    navigator.share=async payload=>{window.sharedReport=payload.text};
  });
  await page.selectOption("#plus-reportScope","2");
  await page.click("#share-report");
  await page.waitForFunction(()=>window.sharedReport);
  const shared=await page.evaluate(()=>window.sharedReport);
  assert.match(shared,/124,50/);
  assert.doesNotMatch(shared,/Stanovanje A|https:/);
  await page.evaluate(()=>go(HOME));
  await page.click(".personal summary");
  await page.selectOption("#theme","light");
  await page.selectOption("#theme","auto");
  await page.emulateMedia({colorScheme:"dark"});
  await page.waitForFunction(()=>document.documentElement.classList.contains("dark"));
  await page.emulateMedia({colorScheme:"light"});
  await page.evaluate(()=>{
    cloudRole="viewer";
    applyCloudState({state:db,revision:db.revision},true);
    go(HOME);
  });
  const published=await page.evaluate(()=>JSON.stringify(db));
  assert.equal(await page.evaluate(()=>Object.keys(db.drafts).length),0);
  assert.deepEqual(await page.locator("nav summary").allTextContents(),["Obračuni","Analize"]);
  await page.click(".launch");
  assert.equal(await page.evaluate(()=>tab),0);
  await page.selectOption("#period",{index:1});
  assert.equal(await page.evaluate(()=>current),await page.evaluate(()=>confirmedKeys().at(-2)));
  for(const id of [6,10,11,12,13,14,16]){
    await page.evaluate(id=>go(id,lastConfirmed()),id);
    assert.equal(await page.evaluate(()=>tab),0);
  }
  for(const width of [360,1280]){
    await page.setViewportSize({width,height:844});
    for(const id of [15,0,1,2,3,4,5,7,8,9]){
      await page.evaluate(id=>go(id,lastConfirmed()),id);
      assert.equal(await page.evaluate(()=>tab),id);
      assert.equal(await page.locator("input,textarea,[contenteditable=true]").count(),0);
      assert.equal(await page.locator("[data-tab]").evaluateAll(links=>links.every(el=>canOpen(Number(el.dataset.tab)))),true);
      assert.doesNotMatch(await page.innerText("#app"),/Evidenca|Nakazilo|Plačila|Poročila|Opozorila|Shrani|Predloga|plačano/i);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    }
  }
  await page.evaluate(()=>go(1,nextPeriod()));
  assert.equal(await page.evaluate(()=>current),latest);
  assert.match(await page.innerText("#app"),/Elektrika VT/);
  await page.evaluate(()=>go(2,lastConfirmed()));
  assert.match(await page.innerText("#app"),/175,00/);
  await page.evaluate(()=>go(3));
  await page.selectOption("#trend-type","usage");
  assert.equal(await page.inputValue("#trend-type"),"usage");
  assert.equal(await page.evaluate(()=>cloudWrite()),false);
  assert.equal(await page.evaluate(()=>remember("theme","light")),false);
  assert.equal(await page.evaluate(()=>JSON.stringify(db)),published);
  await page.evaluate(()=>{
    tab=PLUS.payments;
    render();
  });
  assert.equal(await page.evaluate(()=>tab),15);

  await page.evaluate(()=>{
    db=blankState();
    go(HOME);
  });
  assert.match(await page.innerText("#app"),/Prvi obračun/);
  // A verified downgrade must take priority over an old administrator outbox.
  const roles=await page.evaluate(async()=>{
    const user={...account,emailVerified:true};
    const published={state:demoData(),revision:"published"};
    cloudApi={
      role:async()=>"viewer",
      read:async role=>role==="viewer"?published:null,
      watchRole:()=>()=>{},
      watch:()=>()=>{}
    };
    await beginCloudSession(user);
    const onlineRole=cloudRole;
    const pending=safeLocal(pendingKey())?.role;
    Object.defineProperty(navigator,"onLine",{value:false,configurable:true});
    cloudApi.role=async()=>{throw Error("offline")};
    await beginCloudSession(user);
    return [onlineRole,pending,canWrite(),cloudRole];
  });
  assert.deepEqual(roles,["viewer","admin",false,null]);
  assert.deepEqual(errors,[]);
});
