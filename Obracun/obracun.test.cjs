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
    if(url.pathname==="/cloud-ui.js") return route.fulfill({path:path.join(__dirname,"cloud-ui.js")});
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
  await page.evaluate(()=>{
    cloudRole="viewer";
    db.drafts={};
    go(HOME);
  });
  await page.click(".launch");
  assert.equal(await page.evaluate(()=>tab),0);
  await page.evaluate(()=>go(PLUS.wizard,nextPeriod()));
  assert.equal(await page.evaluate(()=>tab),0);
  await page.evaluate(()=>go(PLUS.reports,lastConfirmed()));
  assert.equal(await page.locator("#plus-save-docs").count(),0);
  await page.selectOption("#plus-reportScope","2");
  assert.match(await page.innerText(".print-report"),/124,50/);
  await page.evaluate(()=>{
    db=blankState();
    go(HOME);
  });
  assert.match(await page.innerText("#app"),/Prvi obračun/);
  assert.deepEqual(errors,[]);
});
