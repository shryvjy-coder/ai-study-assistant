const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {mkdtempSync, rmSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');

const dir = mkdtempSync(path.join(tmpdir(), 'studyai-chapter-navigation-'));
const port = process.env.TEST_CHAPTER_NAV_PORT || '5117';
const url = 'http://127.0.0.1:' + port;
const server = spawn(process.env.PYTHON || 'python', ['launcher.py'], {
  cwd: path.join(__dirname, '..'),
  env: {...process.env, PORT:port, SECRET_KEY:'chapter-navigation-ci-key', FLASK_DEBUG:'0',
    COOKIE_SECURE:'0', DATABASE_PATH:path.join(dir,'test.sqlite'), GEMINI_API_KEY:''},
  stdio:['ignore','ignore','pipe']
});
let browser, serverErrors = '';
server.stderr.on('data', chunk => {serverErrors=(serverErrors+String(chunk)).slice(-12000)});
const check = (condition, message) => {
  assert.ok(condition, message);
  console.log('PASS', message);
};

async function openCourse(page, board, grade, subject, component = 'All components') {
  const details = await page.evaluate(({board, grade, subject, component}) => {
    current.board=board;
    current.grade=grade;
    current.subject=subject;
    current.component=component;
    current.topic=null;
    current.topicId=null;
    renderFilters();
    // Independently read the actual sidebar order, not the raw catalogue order.
    // Check that the sidebar still contains exactly the filtered course.
    const entries=topicList();
    const byId=new Map(entries.map(entry=>[entry.id,entry]));
    const ids=[...document.querySelectorAll('#chapter-list .chapter-item[data-id]')]
      .map(button=>button.dataset.id);
    if(ids.length!==entries.length || new Set(ids).size!==ids.length ||
       ids.some(id=>!byId.has(id)))throw new Error('Sidebar differs from filtered catalogue');
    const chapters=ids.map(id=>byId.get(id));
    if(chapters.length<2)throw new Error('Expected multiple chapters');
    openTopic(chapters[0].title, chapters[0].id);
    location.hash='#study';
    return {
      first:{id:chapters[0].id,title:chapters[0].title},
      second:{id:chapters[1].id,title:chapters[1].title},
      last:{id:chapters[chapters.length-1].id,title:chapters[chapters.length-1].title},
      count:chapters.length
    };
  }, {board,grade,subject,component});
  await page.waitForSelector('#study:not([hidden]) #reader-view:not(.hidden)');
  return details;
}

(async () => {
  for (let i=0;i<120;i++){
    try {if ((await fetch(url+'/api/health')).ok) break;}catch{}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:900},reducedMotion:'no-preference'});
  const errors=[];
  page.on('pageerror', error=>errors.push(error.message));
  await page.goto(url+'#study',{waitUntil:'load'});
  await page.waitForFunction(()=>window.STUDYAI_LONG_NOTES_STATUS && document.querySelector('#study'));
  // Wait for the real onboarding decision, rather than guessing its startup delay.
  await page.waitForFunction(()=>window.StudyAIProduct?.prefs?.().onboardingComplete ||
    document.querySelector('#studyai-onboarding')?.open);
  if(await page.locator('#studyai-onboarding[open]').count()) {
    await page.locator('[data-onboarding-skip]').click();
  }
  await page.waitForFunction(()=>window.StudyAIProduct?.prefs?.().onboardingComplete &&
    !document.querySelector('#studyai-onboarding')?.open && !!window.StudyAIHelp);
  const initial=await openCourse(page,'CBSE','Class 9','Mathematics');
  // More than the old 600ms poll plus 350ms launch delay: the first-run
  // tutorial must not take over an active chapter.
  await page.waitForTimeout(1250);
  check(await page.evaluate(()=>location.hash==='#study' &&
    !window.StudyAIHelp.isTourActive() && !document.getElementById('study').hidden),
    'first-run tutorial does not redirect a deep-linked study session');
  check((await page.locator('#note-title').innerText())===initial.first.title,
    'active chapter survives the first-run tutorial scheduling window');

  // Entering Today should still offer the automatic tutorial.
  await page.evaluate(()=>{location.hash='#today'});
  await page.waitForSelector('#help-guided-tour:not(.hidden)',{timeout:5000});
  await page.locator('[data-tour-skip]').click();
  await page.locator('[data-tour-skip-confirm]').click();
  await page.waitForFunction(()=>!window.StudyAIHelp.isTourActive());

  for(const [board,grade,subject,component] of [
    ['CBSE','Class 9','Mathematics','All components'],
    ['Cambridge IGCSE','IGCSE 9–10','Mathematics','All components'],
    ['Cambridge International AS & A Level','AS Level (11)','Mathematics','Paper 1 + Paper 5 (Statistics 1)']
  ]) {
    const chapters=await openCourse(page,board,grade,subject,component);
    const label=board+' / '+grade+' / '+subject+' / '+component;
    check(await page.locator('#tab-notes > .chapter-next-nav').count()===1,label+' has a next-chapter navigation at the end of Full notes');
    const footer=page.locator('#tab-notes > .chapter-next-nav');
    const currentId=await footer.getAttribute('data-chapter-id');
    const nextId=await footer.locator('#next-chapter-button').getAttribute('data-next-chapter-id');
    const actualLabel=await footer.locator('.next-chapter-name').textContent();
    check(currentId===chapters.first.id,label+' footer belongs to the open chapter: '+JSON.stringify({currentId,expected:chapters.first.id}));
    check(nextId===chapters.second.id,label+' next-chapter ID matches the visible chapter order: '+JSON.stringify({nextId,expected:chapters.second.id}));
    check(actualLabel===chapters.second.title,label+' next-chapter title matches the visible chapter order: '+JSON.stringify({actualLabel,expected:chapters.second.title}));
    check(await footer.locator('.next-chapter-name').isVisible(),label+' next-chapter title is visible');
    check(await page.locator('#next-chapter-button').isEnabled(),label+' next-chapter button is enabled');
    check(await page.evaluate(()=>document.querySelector('#tab-notes').lastElementChild.id==='next-chapter-button' ||
      document.querySelector('#tab-notes').lastElementChild.classList.contains('chapter-next-nav')),
      label+' navigation follows the entire notes body');

    // Dispatch the real DOM click without Playwright's automatic long-page scroll.
    // The physical hover behavior is verified independently below.
    await page.locator('#next-chapter-button').evaluate(node=>node.click());
    check((await page.locator('#note-title').innerText())===chapters.second.title,
      label+' opens the correct second chapter');
    check(await page.evaluate(id=>state.lastTopic===id,chapters.second.id),
      label+' preserves the next chapter as last visited');
    check(await page.locator('#tab-notes > .chapter-next-nav').count()===1,
      label+' re-render does not duplicate chapter navigation');
    // Chapter hash routing and tab transitions can finish after the DOM click.
    // Require the actual Full notes panel to become visible; do not accept a
    // hidden tab merely because it still exists in the DOM.
    await page.locator('#tab-notes').waitFor({state:'visible',timeout:4500}).catch(()=>{});
    const tabState=await page.evaluate(()=>({
      url:location.hash,active:document.querySelector('.article-tabs button.active')?.dataset.tab,
      hidden:document.getElementById('tab-notes')?.classList.contains('hidden'),
      studyHidden:document.getElementById('study')?.hidden,
      readerHidden:document.getElementById('reader-view')?.classList.contains('hidden')
    }));
    check(await page.locator('#tab-notes').isVisible(),
      label+' next chapter opens visible Full notes rather than another tab: '+JSON.stringify(tabState));

    // Last page has no valid next entry and should not wrap to a different course.
    await page.evaluate(id=>{
      const chapter=topicList().find(item=>item.id===id);
      openTopic(chapter.title,chapter.id);
    },chapters.last.id);
    check(await page.locator('#next-chapter-button').isDisabled(),
      label+' last chapter has a disabled end-of-course button');
    check(await page.locator('.next-chapter-name').innerText()==='You have reached the final chapter.',
      label+' last chapter clearly explains the boundary');
  }

  // Sitewide interaction: native buttons, chapter list buttons, and button-styled links.
  const cbse=await openCourse(page,'CBSE','Class 10','Mathematics');
  const css=await page.evaluate(()=>{
    const selectors=['#next-chapter-button','#complete-btn','.chapter-item','.article-tabs button','.dashboard-actions a.button','#open-command'];
    return selectors.map(selector=>{
      const node=document.querySelector(selector);
      const styles=getComputedStyle(node);
      return {selector, duration:styles.transitionDuration.split(',')[0].trim()};
    });
  });
  for (const item of css) {
    check(Math.abs(parseFloat(item.duration)-.75)<.001,
      item.selector+' has a smooth 0.75-second hover transition (+0.25s)');
  }
  // Inspect the loaded CSS rule directly. Long-page auto-scrolling can make a
  // Playwright pointer hover unreliable even when the rule is present and valid.
  const hoverRule=await page.evaluate(()=>{
    const sheet=[...document.styleSheets].find(item=>item.href?.endsWith('/chapter-navigation-motion.css'));
    if(!sheet)return null;
    const rule=[...sheet.cssRules].find(item=>
      item.selectorText?.includes(':hover')&&
      item.style.getPropertyValue('box-shadow').includes('inset')&&
      item.selectorText.includes('button')
    );
    return rule?{
      shadow:rule.style.getPropertyValue('box-shadow'),
      transform:rule.style.getPropertyValue('transform'),
      filter:rule.style.getPropertyValue('filter'),
      important:rule.style.getPropertyPriority('box-shadow')
    }:null;
  });
  check(hoverRule&&hoverRule.important==='important','inward hover rule overrides older outward hover effects');
  check(hoverRule.shadow.includes('inset')&&hoverRule.shadow.includes('rgba(0, 0, 0'),
    'inward hover applies a recessed shadow');
  check(hoverRule.transform.includes('translateY(2px)') &&
      hoverRule.transform.includes('scale('),
    'hover applies a gentle downward press and slight scale instead of no movement');
  check(Number.parseFloat(hoverRule.filter.slice(hoverRule.filter.indexOf('(')+1))<1,
    'inward hover subtly darkens the button');

  // Test the actual computed animation halfway through, not merely CSS rules:
  // we had previously shipped duration declarations that looked unchanged.
  await page.evaluate(()=>{
    document.querySelectorAll('dialog[open]').forEach(d=>d.close());
    const probe=document.createElement('button');
    probe.id='button-motion-probe';
    probe.type='button';
    probe.className='button primary';
    probe.textContent='Press animation test';
    Object.assign(probe.style,{
      position:'fixed',left:'38%',top:'42%',zIndex:'2147483646',
      padding:'16px 24px'
    });
    document.body.appendChild(probe);
  });
  const probe=page.locator('#button-motion-probe');
  const readTransform=()=>page.evaluate(()=>{
    const style=getComputedStyle(document.getElementById('button-motion-probe'));
    const matrix=new DOMMatrixReadOnly(style.transform);
    return {y:matrix.m42,scale:matrix.m11,duration:style.transitionDuration};
  });
  const rest=await readTransform();
  check(Math.abs(rest.y)<.01&&Math.abs(rest.scale-1)<.001,
    'test button begins at its original resting position');
  await probe.hover();
  await page.waitForTimeout(180);
  const midway=await readTransform();
  await page.waitForTimeout(720);
  const pressed=await readTransform();
  check(midway.y>.08&&midway.y<pressed.y-.03 &&
      pressed.y>1.8&&pressed.y<2.1,
    'hover visibly eases through intermediate positions into a 2px press');
  check(midway.scale<1&&midway.scale>pressed.scale &&
      pressed.scale>.98&&pressed.scale<.99,
    'button gradually compresses slightly on hover');
  await page.mouse.down();
  await page.waitForTimeout(260);
  const down=await readTransform();
  check(down.y>2.8&&down.scale<.975,
    'mouse-down adds a firmer, quick physical press');
  await page.mouse.up();
  await page.mouse.move(20,20);
  await page.waitForTimeout(840);
  const released=await readTransform();
  check(Math.abs(released.y)<.06&&Math.abs(released.scale-1)<.005,
    'button softly returns to its resting position on mouse leave');
  await page.emulateMedia({reducedMotion:'reduce'});
  await probe.hover();
  // Allow the new media query to be applied before measuring. Some browser
  // runners can report one stale composited frame at the exact switch.
  await page.waitForFunction(()=>{
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches)return false;
    const button=document.getElementById('button-motion-probe');
    const css=getComputedStyle(button);
    const matrix=new DOMMatrixReadOnly(css.transform);
    return Math.abs(matrix.m42)<.01 && Math.abs(matrix.m11-1)<.001 &&
      css.transitionDuration.split(',').every(x=>parseFloat(x)===0);
  },null,{timeout:2500});
  const reduced=await readTransform();
  check(Math.abs(reduced.y)<.01 &&
      Math.abs(reduced.scale-1)<.001 &&
      reduced.duration.split(',').every(duration=>parseFloat(duration)===0),
    'Windows reduced-motion preference disables button movement and transitions: '+
      JSON.stringify(reduced));
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>document.getElementById('button-motion-probe').remove());

  check(errors.length===0,'no JavaScript page errors: '+errors.join('; '));
  console.log('CHAPTER NAVIGATION AND BUTTON HOVER OK');
})().catch(error=>{
  console.error(error);
  console.error(serverErrors);
  process.exitCode=1;
}).finally(async()=>{
  if(browser)await browser.close().catch(()=>{});
  server.kill();
  rmSync(dir,{recursive:true,force:true});
});
