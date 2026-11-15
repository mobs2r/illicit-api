'use strict';
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const sharp=require('sharp');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');

(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{channel:process.env.PLAYWRIGHT_CHANNEL||'msedge'})});
  try{
    for(const scheme of ['light','dark']){
      const page=await browser.newPage({viewport:{width:1000,height:700},colorScheme:scheme});
      await page.route('https://host.test/**',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><html><head><style>html{color-scheme:dark}body{margin:0;background:linear-gradient(#353145,#272533);height:100vh}iframe{border:0;width:80%;height:600px;margin:30px 10%}</style></head><body><iframe src="https://strike.test${new URL(route.request().url()).pathname}"></iframe></body></html>`}));
      await page.route('https://strike.test/**',route=>{
        const part=new URL(route.request().url()).pathname.split('/').pop();
        const file=part==='main'?'extension-main.html':part==='config'?'extension-config.html':part==='extension.css'?'extension.css':null;
        if(!file)return route.fulfill({contentType:'application/javascript',body:''});
        return route.fulfill({path:path.join(__dirname,file),contentType:file.endsWith('.css')?'text/css':'text/html'});
      });
      for(const surface of ['main','config']){
        await page.goto(`https://host.test/${surface}`);
        const frame=page.frameLocator('iframe');
        await frame.locator('.site-footer').waitFor();
        await frame.locator('body').evaluate(()=>document.fonts.ready);
        const footer=await frame.locator('.site-footer').boundingBox();
        const y=Math.floor(footer.y+footer.height/2);
        const png=await page.screenshot({path:path.join(os.tmpdir(),`strike-background-${surface}-${scheme}.png`)});
        const {data,info}=await sharp(png).removeAlpha().raw().toBuffer({resolveWithObject:true});
        const pixel=x=>[...data.subarray((y*info.width+x)*info.channels,(y*info.width+x)*info.channels+3)];
        // Empty footer, clear of the lockup and the shell's bottom-right wash.
        const outside=pixel(50),inside=pixel(400);
        console.log({surface,scheme,inside,outside});
        assert.ok(inside.every((v,i)=>Math.abs(v-outside[i])<=1),`${surface}/${scheme}: iframe must reveal the same host gradient`);
      }
      await page.close();
    }
    console.log('Iframe paint checks passed in light and dark browser preferences.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
