const { chromium, devices } = require('playwright');
(async()=>{const b=await chromium.launch();const v=[];
for(const path of ['/owner.html','/order.html#abc','/owner-calculator.html','/']){const p=await (await b.newContext({...devices['iPhone 13']})).newPage();
p.on('console',m=>{if(/Content Security Policy|Refused to/i.test(m.text()))v.push(path+': '+m.text().slice(0,160))});
await p.goto('http://localhost:4180'+path);await p.waitForTimeout(2500);
if(path==='/owner.html'){await p.click('.auth-key summary');await p.fill('#key','local-e2e-only');await p.click('#login-form button');await p.waitForSelector('#workspace:not([hidden])');await p.waitForTimeout(2500);await p.click('#bell');await p.waitForTimeout(500);}
if(path==='/'){await p.waitForFunction(()=>document.querySelectorAll('#catalog-grid article').length>0,null,{timeout:20000});console.log('home cards ok');}
}
console.log('CSP violations:',v.length?[...new Set(v)].slice(0,10):'none');await b.close();})();
