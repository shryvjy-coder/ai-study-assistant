const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const path=require('node:path');
const {chromium}=require('playwright');

const dir=mkdtempSync(path.join(tmpdir(),'studyai-checkable-lessons-'));
const port=process.env.TEST_LESSON_PROGRESS_PORT||'5137';
const base='http://127.0.0.1:'+port;
const server=spawn(process.env.PYTHON||'python',['launcher.py'],{
  cwd:path.join(__dirname,'..'),
  env:{...process.env,PORT:port,SECRET_KEY:'local-checkable-lessons',
    FLASK_DEBUG:'0',COOKIE_SECURE:'0',
    DATABASE_PATH:path.join(dir,'studyai.sqlite'),GEMINI_API_KEY:''},
  stdio:['ignore','ignore','pipe']
});
let browser,stderr='';
server.stderr.on('data',data=>{stderr=(stderr+String(data)).slice(-6000)});
const check=(ok,message)=>{assert.ok(ok,message);console.log('PASS',message)};

(async()=>{
  let running=false;
  for(let i=0;i<100;i++){
    try{if((await fetch(base+'/api/health')).ok){running=true;break}}catch{}
    await new Promise(resolve=>setTimeout(resolve,120));
  }
  check(running,'local server starts');
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({
    viewport:{width:1600,height:900},reducedMotion:'reduce'
  });
  const errors=[];
  page.on('pageerror',error=>errors.push(String(error.message)));
  await page.goto(base+'#study',{waitUntil:'load'});
  await page.waitForFunction(()=>!!window.StudyAIProgress&&!!window.StudyAILessonReader);
  const entryId=await page.evaluate(()=>{
    const e=STUDY_DATA.find(x=>x.board==='CBSE'&&
      x.grade==='Class 9'&&x.subject==='Mathematics'&&
      x.title==='The World of Numbers');
    if(!e)throw Error('World of Numbers chapter unavailable');
    current={board:e.board,grade:e.grade,subject:e.subject,
      topic:e.title,topicId:e.id,component:'All components'};
    renderFilters();
    openTopic(e.title,e.id);
    return e.id;
  });
  // Product onboarding opens 450ms after mount on a new profile. Closing
  // the dialog before that timer fires does not persist the skip preference,
  // so it can reopen later and intercept actual Playwright pointer clicks.
  // Follow the real user Skip action before testing the chapter controls.
  await page.waitForFunction(()=>!!window.StudyAIProduct?.prefs);
  if(!await page.evaluate(()=>StudyAIProduct.prefs().onboardingComplete)){
    await page.locator('#studyai-onboarding[open]').waitFor({state:'visible',timeout:3000});
    await page.locator('#studyai-onboarding [data-onboarding-skip]').click();
    await page.waitForFunction(()=>StudyAIProduct.prefs().onboardingComplete &&
      !document.querySelector('#studyai-onboarding')?.open);
  }
  const chapter=page.locator('#chapter-list .chapter-item[data-id="'+entryId+'"]');
  const rows=page.locator('.studyai-lesson-rail .studyai-lesson-row');
  const leafRows=page.locator('.studyai-lesson-rail .studyai-sublesson-row');
  const leafGroups=await page.evaluate(id=>StudyAIProgress.outline(id),entryId);
  const expectedTotal=leafGroups.reduce((sum,g)=>sum+g.leaves.length,0);
  const firstSize=leafGroups[0].leaves.length;
  const secondSize=leafGroups[1].leaves.length;
  const fifthSize=leafGroups[4].leaves.length;
  check(firstSize>=3 && expectedTotal>30,
    'world of numbers exposes detailed authored child subtopics, not a 15-lesson ceiling');
  check(await leafRows.count()===expectedTotal,
    'every authored child page has its own selectable navigation row');
  const progress=()=>page.evaluate(id=>StudyAIProgress.summary(id),entryId);

  check(await page.locator('#study.studyai-progress-active').count()===1,
    'chapter checklist layout activates only for CBSE Class 9 Maths');
  check(await page.locator('#study .studyai-notes-nav .chapter-rail').count()===1 &&
      await page.locator('#study .studyai-notes-nav .studyai-lesson-rail').count()===1,
    'chapter list and lesson checklist share a single notes contents panel');
  check((await page.evaluate(()=>getComputedStyle(document.querySelector(
    '#study .reader-layout')).gridTemplateColumns.split(' ').length))===2,
    'desktop uses a contents panel and a wide notes column');

  // Center the familiar-sized notes pane in the available reading area.
  // When the contents dock is expanded, the usable area starts farther
  // right and naturally shifts the (still centered) notes pane rightward.
  await page.setViewportSize({width:2400,height:1000});
  const measure=()=>page.evaluate(()=>{
    const shell=document.querySelector('#study>.shell').getBoundingClientRect();
    const reader=document.querySelector('#study .reader').getBoundingClientRect();
    const prose=document.querySelector('#study #detailed-notes .note-prose').getBoundingClientRect();
    return {
      shellWidth:shell.width,
      width:reader.width,
      center:reader.left+reader.width/2,
      proseWidth:prose.width,
      viewport:window.innerWidth
    };
  });
  const expandedReading=await measure();
  check(expandedReading.shellWidth>2300 &&
      expandedReading.width>=1155 && expandedReading.width<=1165,
    'notes return to their former 1160px width, within the wide Study workspace: '+
      JSON.stringify(expandedReading));
  check(expandedReading.proseWidth>550 && expandedReading.proseWidth<1050,
    'lesson text regains a readable capped width instead of filling an ultra-wide line');
  await page.evaluate(()=>document.getElementById('toggle-notes-nav').click());
  const minimizedReading=await measure();
  check(Math.abs(minimizedReading.center-minimizedReading.viewport/2)<80,
    'minimized Contents centers the reading card near the middle of the page');
  check(expandedReading.center-minimizedReading.center>150 &&
      Math.abs(expandedReading.width-minimizedReading.width)<2,
    'opening Contents pushes the notes right but does not widen the card');
  await page.evaluate(()=>document.getElementById('toggle-notes-nav').click());

  // Check the inner content caps as well: the previous update accidentally
  // stretched individual paragraphs and concept illustrations too far.
  const readable=await page.evaluate(()=>{
    const prose=document.querySelector('#study #detailed-notes .note-prose');
    const sample=document.createElement('div');
    sample.className='studyai-lesson-subtopic';
    const paragraph=document.createElement('p');
    paragraph.textContent='Example explanation';
    const figure=document.createElement('figure');
    figure.className='studyai-concept-figure';
    figure.innerHTML='<svg viewBox="0 0 1200 600" aria-label="Layout test"></svg>';
    sample.append(paragraph,figure);
    prose.appendChild(sample);
    const svg=figure.querySelector('svg');
    const selector=document.querySelector('#study #detailed-notes .studyai-topic-select');
    const personal=document.querySelector('#study .personal-note-wrap');
    const data={
      paragraphWidth:paragraph.getBoundingClientRect().width,
      diagramWidth:svg.getBoundingClientRect().width,
      selectorMaxWidth:selector?getComputedStyle(selector).maxWidth:null,
      personalMaxWidth:personal?getComputedStyle(personal).maxWidth:null
    };
    sample.remove();
    return data;
  });
  check(readable.paragraphWidth<1050 &&
      readable.diagramWidth<=752 &&
      readable.selectorMaxWidth==='680px' &&
      readable.personalMaxWidth==='820px',
    'inner paragraphs, diagrams, lesson selector and personal notes return to readable sizing: '+
      JSON.stringify(readable));
  await page.setViewportSize({width:1600,height:900});

  const toggle=page.locator('#toggle-notes-nav');
  const widthBefore=await page.evaluate(()=>getComputedStyle(document.querySelector(
    '#study .reader-layout')).gridTemplateColumns.split(' ').map(Number.parseFloat)[1]);
  await toggle.click();
  check(await toggle.getAttribute('aria-expanded')==='false' &&
      await page.locator('#studyai-notes-nav-content').isHidden(),
    'minimize hides chapter and lesson lists with an accessible toggle');
  const widthAfter=await page.evaluate(()=>getComputedStyle(document.querySelector(
    '#study .reader-layout')).gridTemplateColumns.split(' ').map(Number.parseFloat)[1]);
  check(widthAfter>widthBefore+150,
    'minimizing returns the contents column width to the lesson');
  check(await page.evaluate(()=>localStorage.getItem('studyai-notes-contents-minimized-v1'))==='1',
    'minimized preference is saved locally');
  await toggle.click();
  check(await toggle.getAttribute('aria-expanded')==='true' &&
      await page.locator('#studyai-notes-nav-content').isVisible(),
    'contents panel reopens without losing chapters or lessons');
  const chapterToggle=page.locator('#collapse-chapters');
  const subtopicToggle=page.locator('#collapse-subtopics');
  const chapterBody=page.locator('#chapter-list');
  const subtopicBody=page.locator('#studyai-subtopics-content');
  check(await chapterToggle.count()===1 && await subtopicToggle.count()===1,
    'chapters and subtopics have distinct minimize controls');
  const sectionLayout=await page.evaluate(()=>{
    const chapters=document.querySelector('#study .chapter-rail').getBoundingClientRect();
    const subtopics=document.querySelector('#study .studyai-subtopics-group').getBoundingClientRect();
    const reader=document.querySelector('#study .reader').getBoundingClientRect();
    return {
      adjacent:subtopics.left>=chapters.right-2 && reader.left>=subtopics.right-2,
      aligned:Math.abs(chapters.top-subtopics.top)<3,
      chapterWidth:chapters.width,subtopicWidth:subtopics.width
    };
  });
  check(sectionLayout.adjacent && sectionLayout.aligned &&
      sectionLayout.chapterWidth>175 && sectionLayout.subtopicWidth>175,
    'desktop places Chapters and Subtopics side by side, with full notes on the right');
  const dockWidth=()=>page.evaluate(()=>parseFloat(getComputedStyle(
    document.querySelector('#study .reader-layout')).gridTemplateColumns));
  const expandedDock=await dockWidth();
  await chapterToggle.dispatchEvent('click');
  check(await chapterToggle.getAttribute('aria-expanded')==='false' &&
      await chapterBody.isHidden() && await subtopicBody.isVisible(),
    'minimizing chapters leaves subtopics expanded and visible');
  check(await chapterToggle.locator('.studyai-section-mini-text').isVisible() &&
      await chapterToggle.locator('.studyai-section-mini-text').textContent()==='Chapters',
    'minimized Chapters column keeps a visible, named expand target');
  const chaptersMinWidth=await dockWidth();
  check(chaptersMinWidth<expandedDock-100 &&
      chaptersMinWidth>200 &&
      await page.locator('#study.studyai-chapters-minimized').count()===1,
    'minimizing only Chapters shrinks its own column and enlarges the reader');
  check(await rows.count()===15,
    'minimizing chapters preserves every lesson checkbox');
  await subtopicToggle.dispatchEvent('click');
  check(await subtopicToggle.getAttribute('aria-expanded')==='false' &&
      await subtopicBody.isHidden() && await chapterBody.isHidden(),
    'subtopics can minimize independently of chapters');
  check(await subtopicToggle.locator('.studyai-section-mini-text').isVisible() &&
      await subtopicToggle.locator('.studyai-section-mini-text').textContent()==='Subtopics' &&
      await chapterToggle.locator('.studyai-section-mini-text').isVisible(),
    'both minimized columns show distinctive Chapters and Subtopics labels');
  const bothMinWidth=await dockWidth();
  check(bothMinWidth<chaptersMinWidth-100 &&
      await page.locator('#study.studyai-chapters-minimized.studyai-subtopics-minimized').count()===1,
    'minimizing both columns leaves two compact tabs and maximal reading space');
  await chapterToggle.dispatchEvent('click');
  check(await chapterBody.isVisible() && await subtopicBody.isHidden() &&
      Math.abs((await dockWidth())-chaptersMinWidth)<3,
    'expanding Chapters restores its column without unexpectedly expanding Subtopics');
  await subtopicToggle.dispatchEvent('click');
  check(await chapterBody.isVisible() && await subtopicBody.isVisible() &&
      Math.abs((await dockWidth())-expandedDock)<3,
    'expanding both restores parallel columns without losing lesson controls');
  check(await page.evaluate(()=>localStorage.getItem(
      'studyai-notes-chapters-minimized-v1')==='0' &&
      localStorage.getItem('studyai-notes-subtopics-minimized-v1')==='0'),
    'each row saves its independent state');
  check((await page.evaluate(()=>document.querySelector('#study>.shell').getBoundingClientRect().width))>1400,
    'notes use almost the full desktop width rather than the old narrow centered shell');
  check(await rows.count()===15,'World of Numbers retains 15 lesson group headings');
  check((await progress()).total===expectedTotal&&(await progress()).done===0,
    'new reader counts all actual nested pages, without a fixed limit');
  check((await chapter.locator('.studyai-progress-ring').getAttribute('aria-label')).includes(
    '0 of '+expectedTotal+' subtopics complete'),
    'chapter ring describes its starting detailed-subtopic progress');

  // Validate all fourteen textbook chapters, not just the current one.
  const coverage=await page.evaluate(()=>{
    const chapters=STUDY_DATA.filter(e=>e.board==='CBSE'&&e.grade==='Class 9'&&
      e.subject==='Mathematics'&&window.CBSE_CLASS9_MATH_FULL_NOTES?.[e.title]);
    return {
      totals:StudyAIProgress.courseTotals(),
      chapters:chapters.map(entry=>{
        const outline=StudyAIProgress.outline(entry.id);
        return {title:entry.title,groups:outline.length,
          leaves:outline.reduce((n,g)=>n+g.leaves.length,0),
          valid:outline.every(g=>g.leaves.every(l=>
            l.groupIndex===g.index && !!l.title && !!l.key))}
      })
    };
  });
  check(coverage.totals.chapters===14&&coverage.chapters.length===14,
    'all 14 Ganita Manjari Mathematics chapters have a detailed outline');
  check(coverage.chapters.every(item=>item.valid &&
      item.groups>=4&&item.leaves>item.groups),
    'every chapter exposes more selectable real pages than major lessons: '+
      JSON.stringify(coverage.chapters));
  check(coverage.totals.subtopics===
      coverage.chapters.reduce((sum,c)=>sum+c.leaves,0) &&
      coverage.totals.subtopics>100,
    'course counts come from authored data, not a 62/189-page hardcoded target: '+
      JSON.stringify(coverage.totals));
  check(await page.locator('#study #complete-btn').isHidden(),
    'old chapter-wide completion button is hidden to avoid ambiguous status');

  // Reading to the visible end of a focused page saves progress without
  // asking the student to click the manual completion checkbox.
  const autoLeaf=leafGroups[0].leaves.find(leaf=>leaf.kind==='subtopic');
  check(!!autoLeaf,'scroll completion test has an authored child page');
  await page.evaluate(key=>window.StudyAILessonReader.goToLeaf(key),autoLeaf.key);
  check((await progress()).done===0,
    'opening a child page never automatically marks it complete');
  const placePageEnd=()=>page.evaluate(()=>{
    const section=document.querySelector(
      '#detailed-notes .actual-note-topic.studyai-current-topic:not([hidden])');
    if(!section)throw Error('No visible lesson section');
    window.scrollBy(0,section.getBoundingClientRect().bottom-window.innerHeight+75);
  });
  await placePageEnd();
  await page.waitForTimeout(80);
  check((await progress()).done===0,
    'programmatic scroll or navigation alone does not earn completion');
  await page.mouse.move(1200,420);
  await page.mouse.wheel(0,110);
  await page.waitForFunction(id=>StudyAIProgress.summary(id).done===1,entryId);
  check(await page.evaluate(id=>StudyAIProgress.completedKeys(id)
    .includes(window.StudyAILessonReader.activeLeafKey()),entryId),
    'downward scrolling to the end checks the selected child and stores its stable key');
  check((await chapter.locator('.studyai-progress-ring').getAttribute('aria-label'))
    .includes('1 of '+expectedTotal),
    'scroll completion immediately updates the chapter progress ring');
  await page.evaluate(key=>{
    const row=[...document.querySelectorAll('.studyai-sublesson-row')]
      .find(item=>item.dataset.leafKey===key);
    if(!row)throw Error('Missing child checklist row');
    row.querySelector('.studyai-sublesson-toggle').click();
  },autoLeaf.key);
  check((await progress()).done===0,
    'student can manually undo a scroll-completed lesson');
  await page.waitForTimeout(100);
  check((await progress()).done===0,
    'manually unchecking is not instantly undone without another reading scroll');

  // Reading the overview to its end checks all of that major lesson's leaves.
  await page.evaluate(()=>window.StudyAILessonReader.goTo(0));
  check((await progress()).done===0,
    'changing from focused page to overview does not silently mark progress');
  await placePageEnd();
  await page.waitForTimeout(60);
  check((await progress()).done===0,
    'jumping to the group end programmatically does not count as reading');
  await page.mouse.wheel(0,110);
  await page.waitForFunction(id=>StudyAIProgress.summary(id).done>0,entryId);
  check((await progress()).done===firstSize,
    'scrolling to lesson overview end completes exactly its authored children');
  await rows.nth(0).locator('.studyai-lesson-toggle').dispatchEvent('click');
  check((await progress()).done===0,
    'lesson-level manual uncheck still works after automatic group completion');

  // The checkbox belongs to the lesson, not to the surrounding chapter link.
  await rows.nth(0).locator('.studyai-lesson-toggle').dispatchEvent('click');
  check((await progress()).done===firstSize,
    'major lesson checkbox completes each of its actual child subtopics');
  check(await rows.nth(0).locator('.studyai-lesson-toggle').getAttribute('aria-checked')==='true',
    'checkbox reports completion accessibly');
  check((await chapter.locator('.studyai-progress-ring').getAttribute('aria-label')).includes(
    firstSize+' of '+expectedTotal+' subtopics complete'),
    'chapter ring reflects the number of completed child subtopics');

  await rows.nth(1).locator('.studyai-lesson-toggle').dispatchEvent('click');
  check((await progress()).done===firstSize+secondSize,
    'second major lesson completes its own set of children independently');
  await rows.nth(0).locator('.studyai-lesson-toggle').dispatchEvent('click');
  check((await progress()).done===secondSize,
    'checking the first parent again leaves only the second group completed');

  // The inline completion action is linked to the same underlying lesson.
  await page.evaluate(()=>window.StudyAILessonReader.goTo(0));
  const inline=page.locator(
    '#detailed-notes .actual-note-topic:not([hidden]) > .studyai-inline-completion:not(.studyai-inline-leaf-only) .studyai-inline-complete');
  check(await inline.count()===1,
    'major lesson overview retains one inline Mark as complete action');
  await inline.dispatchEvent('click');
  check((await progress()).done===firstSize+secondSize,
    'inline parent action and nested sidebar checkboxes share the same state');
  check(await rows.nth(0).locator('.studyai-lesson-toggle').getAttribute('aria-checked')==='true',
    'inline completion immediately checks its matching sidebar entry');
  check(await page.locator('#detailed-notes .actual-note-topic:not([hidden])').count()===1,
    'all notes remain one complete lesson at a time');

  await rows.nth(4).locator('.studyai-lesson-link').dispatchEvent('click');
  check(await page.locator('.studyai-topic-select').inputValue()==='4',
    'clicking lesson title opens the correct lesson');
  check(await rows.nth(4).locator('.studyai-lesson-link').getAttribute('aria-current')==='page',
    'selected lesson receives accessible current-page state');

  // Every authored nested page can also be studied and completed separately.
  const focused=leafGroups[0].leaves.find(leaf=>leaf.kind==='subtopic');
  check(!!focused,'first major lesson has at least one genuine authored subsection');
  await page.evaluate(key=>window.StudyAILessonReader.goToLeaf(key),focused.key);
  check(await page.evaluate(()=>window.StudyAILessonReader.activeLeafKey())===focused.key,
    'child navigation opens an independent sub-subtopic page');
  check(await page.locator(
    '#detailed-notes .actual-note-topic:not([hidden]) .studyai-lesson-subtopic:not([hidden])').count()===1,
    'focused sub-subtopic shows just its teaching material, not an endless chapter');
  check(await page.locator('.studyai-sublesson-row.is-active .studyai-sublesson-link').count()===1,
    'currently selected child has a highlighted, accessible navigation link');
  const leafTick=leafRows.filter({has:page.locator(
    '.studyai-sublesson-link')}).filter({hasText:focused.title})
    .first().locator('.studyai-sublesson-toggle');
  // Clear just the selected child, not its completed parent group.
  await leafTick.dispatchEvent('click');
  check((await progress()).done===firstSize+secondSize-1,
    'individual child checkbox updates fine-grained progress');
  check(await rows.nth(0).locator('.studyai-lesson-toggle')
    .getAttribute('aria-checked')==='mixed',
    'partly completed major lesson displays a mixed completion state');
  await leafTick.dispatchEvent('click');
  check((await progress()).done===firstSize+secondSize,
    'child completion is independently reversible');
  await page.evaluate(()=>window.StudyAILessonReader.goTo(0));

  // Test 100%, then reversibility of the derived chapter completion state.
  for(let i=0;i<15;i++){
    if(await rows.nth(i).locator('.studyai-lesson-toggle').getAttribute('aria-checked')!=='true'){
      await rows.nth(i).locator('.studyai-lesson-toggle').dispatchEvent('click');
    }
  }
  check((await progress()).done===expectedTotal,
    'completing all detailed subtopics fills the chapter, regardless of count');
  check((await chapter.locator('.studyai-progress-ring').getAttribute('aria-label')).includes(
    '100 percent'),'ring reaches 100 percent');
  check(await page.evaluate(id=>state.completed.includes(id),entryId),
    'complete chapter also updates the existing StudyAI dashboard state');
  await rows.nth(4).locator('.studyai-lesson-toggle').dispatchEvent('click');
  check((await progress()).done===expectedTotal-fifthSize,
    'unchecking a parent reverses only its own child completion marks');
  check(!await page.evaluate(id=>state.completed.includes(id),entryId),
    'partially completed chapters are no longer shown as entirely complete');
  check(await page.evaluate(({id,total})=>{
    const saved=JSON.parse(localStorage.getItem('studyai-multicurriculum-v1'));
    return saved.studyaiLessonProgress[id]?.length===total;
  },{id:entryId,total:expectedTotal-fifthSize}),
    'per-subtopic checks persist in existing StudyAI local state');

  await chapterToggle.dispatchEvent('click');
  await page.reload({waitUntil:'load'});
  await page.waitForFunction(()=>window.StudyAIProgress&&
    document.querySelectorAll('.studyai-lesson-rail .studyai-lesson-row').length===15);
  // A full reload may return to the Today route. Reopen the Study page through
  // the application's own router before asserting whether panels are visible.
  await page.evaluate(()=>{
    location.hash='#study';
    applyAppPageRoute({scroll:false});
  });
  await page.waitForFunction(()=>document.getElementById('study')?.hidden===false);
  const reloadPanel=await page.evaluate(()=>({
    chapterExpanded:document.getElementById('collapse-chapters')?.getAttribute('aria-expanded'),
    chaptersHidden:document.getElementById('chapter-list')?.hidden,
    chaptersVisible:getComputedStyle(document.getElementById('chapter-list')).display!=='none',
    subtopicsHidden:document.getElementById('studyai-subtopics-content')?.hidden,
    subtopicsVisible:getComputedStyle(document.getElementById('studyai-subtopics-content')).display!=='none',
    chapterPreference:localStorage.getItem('studyai-notes-chapters-minimized-v1'),
    subtopicPreference:localStorage.getItem('studyai-notes-subtopics-minimized-v1'),
    studyHidden:document.getElementById('study')?.hidden,
    chapterCount:document.querySelectorAll('.studyai-lesson-rail .studyai-lesson-row').length
  }));
  check(await chapterToggle.getAttribute('aria-expanded')==='false' &&
      await chapterBody.isHidden() && await subtopicBody.isVisible(),
    'independent chapter collapse persists across a full browser reload: '+JSON.stringify(reloadPanel));
  await chapterToggle.dispatchEvent('click');
  check((await progress()).done===expectedTotal-fifthSize,
    'detailed subtopic completion survives a full browser reload');
  check((await page.locator('#chapter-list .chapter-item[data-id="'+entryId+'"] .studyai-progress-ring')
    .getAttribute('aria-label')).includes((expectedTotal-fifthSize)+' of '+expectedTotal),
    'the circle restores the correct saved percentage');

  const another=await page.evaluate(()=>{
    const e=STUDY_DATA.find(x=>x.board==='CBSE'&&x.grade==='Class 9'&&
      x.subject==='Mathematics'&&x.title==='Exploring Algebraic Identities');
    return e?.id||null;
  });
  check(!!another,'a separate Class 9 Maths chapter exists');
  await page.locator('#chapter-list .chapter-item[data-id="'+another+'"]').dispatchEvent('click');
  const otherInfo=await page.evaluate(id=>StudyAIProgress.summary(id),another);
  check(otherInfo.total>=4,'a different Maths chapter also has selectable topic lessons');
  check(await page.locator('.studyai-lesson-rail .studyai-lesson-row').count()===otherInfo.lessonCount &&
      await page.locator('.studyai-lesson-rail .studyai-sublesson-row').count()===otherInfo.total,
    'both major lessons and nested pages update when another chapter is selected');
  await page.locator('.studyai-lesson-rail .studyai-lesson-row').first()
    .locator('.studyai-lesson-toggle').dispatchEvent('click');
  const secondChapterFirstSize=await page.evaluate(id=>
    StudyAIProgress.outline(id)[0].leaves.length,another);
  check((await page.evaluate(id=>StudyAIProgress.summary(id),another)).done===
      secondChapterFirstSize,
    'another chapter tracks all its independently authored children');
  check((await progress()).done===expectedTotal-fifthSize,
    'checking another chapter does not overwrite the first chapter progress');

  await page.setViewportSize({width:570,height:840});
  check((await page.evaluate(()=>getComputedStyle(document.querySelector(
    '#study .reader-layout')).display))==='block',
    'small screens stack the combined contents panel above the notes');
  const mobileColumns=await page.evaluate(()=>{
    const chapters=document.querySelector('#study .chapter-rail').getBoundingClientRect();
    const subtopics=document.querySelector('#study .studyai-subtopics-group').getBoundingClientRect();
    return {
      stacked:subtopics.top>=chapters.bottom-2,
      // Scope this check to study navigation itself: the app's other
      // sections may independently overflow the page at small widths.
      fit:chapters.left>=-2 && subtopics.left>=-2 &&
        chapters.right<=window.innerWidth+4 &&
        subtopics.right<=window.innerWidth+4,
      chapterWidth:chapters.width,
      chaptersRight:chapters.right,subtopicsRight:subtopics.right,
      viewport:window.innerWidth
    };
  });
  check(mobileColumns.stacked && mobileColumns.fit && mobileColumns.chapterWidth>250,
    'mobile stacks both study navigation sections without overflow: '+JSON.stringify(mobileColumns));
  // Onboarding may surface asynchronously in this otherwise unrelated
  // page test. Dispatch the existing toggle handler directly on mobile;
  // normal pointer clicking is covered earlier in this browser test.
  await toggle.dispatchEvent('click');
  check(await page.locator('#studyai-notes-nav-content').isHidden() &&
      await page.locator('#study .reader').isVisible(),
    'mobile readers can minimize the contents while keeping the note visible');
  await toggle.dispatchEvent('click');
  await page.setViewportSize({width:1600,height:900});

  // The normal-motion experience is slower by 250ms; reduced-motion checks
  // above still confirm immediate accessibility-friendly state changes.
  await page.emulateMedia({reducedMotion:'no-preference'});
  const durations=await page.evaluate(()=>{
    const layout=document.querySelector('#study .reader-layout');
    const navButton=document.getElementById('collapse-chapters');
    const row=document.querySelector('#study .studyai-lesson-row');
    const bar=document.querySelector('#study .studyai-rail-progress-fill');
    return {
      layout:getComputedStyle(layout).transitionDuration,
      button:getComputedStyle(navButton).transitionDuration,
      row:getComputedStyle(row).transitionDuration,
      progress:getComputedStyle(bar).transitionDuration
    };
  });
  check(durations.layout.includes('0.55s') &&
      durations.button.includes('0.75s') &&
      durations.row.includes('0.41s') &&
      durations.progress.includes('0.45s'),
    'existing notes transitions remain lengthened; dock resize lasts 550 ms');

  // Assert MOVEMENT at intermediate frames, not merely an animation property
  // being defined. The earlier test passed despite the panel visually snapping.
  const measureTrack=()=>page.evaluate(()=>parseFloat(getComputedStyle(
    document.querySelector('#study .reader-layout')).gridTemplateColumns));
  const expandedTrack=await measureTrack();
  check(expandedTrack>450,'expanded parallel columns occupy a readable width');
  await page.evaluate(()=>document.getElementById('toggle-notes-nav').click());
  await page.waitForFunction(()=>{
    const track=parseFloat(getComputedStyle(document.querySelector(
      '#study .reader-layout')).gridTemplateColumns);
    return track>90&&track<440;
  },null,{timeout:1500});
  const midwayTrack=await measureTrack();
  check(midwayTrack>90&&midwayTrack<440 &&
      !(await page.locator('#studyai-notes-nav-content').getAttribute('hidden')),
    'actual dock width moves through intermediate frames with content still rendered');
  await page.waitForFunction(()=>document.getElementById(
    'studyai-notes-nav-content').hidden,null,{timeout:2000});
  await page.waitForFunction(()=>parseFloat(getComputedStyle(
    document.querySelector('#study .reader-layout')).gridTemplateColumns)<54,
    null,{timeout:2000});
  // Capture opening widths on consecutive animation frames INSIDE the page.
  // A standalone polling call can miss a 550ms CSS transition entirely when
  // the test runner pauses between browser protocol round trips.
  const openingWidths=await page.evaluate(()=>new Promise(resolve=>{
    const layout=document.querySelector('#study .reader-layout');
    const widths=[];
    const start=performance.now();
    document.getElementById('toggle-notes-nav').click();
    const sample=()=>{
      widths.push(parseFloat(getComputedStyle(layout).gridTemplateColumns));
      if(performance.now()-start>=850)resolve(widths);
      else requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }));
  const openState=await page.evaluate(()=>{
    const element=document.getElementById('studyai-notes-nav-content');
    return {
      hidden:element.hidden,
      inert:element.inert,
      display:getComputedStyle(element).display,
      visibility:getComputedStyle(element).visibility,
      opacity:getComputedStyle(element).opacity,
      height:element.getBoundingClientRect().height,
      studyHidden:document.getElementById('study').hidden,
      collapsed:document.getElementById('study').classList.contains('studyai-nav-collapsed'),
      expanded:document.getElementById('toggle-notes-nav').getAttribute('aria-expanded')
    };
  });
  check(openingWidths.some(width=>width>90&&width<440) &&
      await page.locator('#studyai-notes-nav-content').isVisible(),
    'opening dock animates through intermediate widths rather than snapping: '+JSON.stringify({first:openingWidths.slice(0,8),last:openingWidths.slice(-8),min:Math.min(...openingWidths),max:Math.max(...openingWidths),panel:openState}));
  await page.waitForFunction(()=>parseFloat(getComputedStyle(
    document.querySelector('#study .reader-layout')).gridTemplateColumns)>540,
    null,{timeout:2000});
  await page.waitForFunction(()=>document.querySelector('#studyai-notes-nav-content')
    .getAnimations().length===0,null,{timeout:2000});

  const expandedChapterHeight=await page.locator('#chapter-list').evaluate(
    element=>element.getBoundingClientRect().height);
  await page.evaluate(()=>document.getElementById('collapse-chapters').click());
  await page.waitForFunction(fullHeight=>{
    const element=document.getElementById('chapter-list');
    const height=element.getBoundingClientRect().height;
    return height>5&&height<fullHeight-5;
  },expandedChapterHeight,{timeout:1500});
  check(!(await page.locator('#chapter-list').getAttribute('hidden')),
    'chapter row remains rendered and visibly shrinks mid-animation');
  const chapterMotion=await page.evaluate(()=>document.getElementById('chapter-list')
    .getAnimations().some(animation=>animation.effect?.getTiming().duration===500));
  check(chapterMotion,'chapters minimize with a 500 ms height-and-opacity animation');
  await page.waitForFunction(()=>document.getElementById('chapter-list').hidden);
  await page.evaluate(()=>document.getElementById('collapse-chapters').click());
  await page.waitForFunction(()=>{
    const element=document.getElementById('chapter-list');
    return !element.hidden && element.getAnimations().length===0;
  });
  await page.evaluate(()=>document.getElementById('collapse-subtopics').click());
  const subtopicMotion=await page.evaluate(()=>document.getElementById('studyai-subtopics-content')
    .getAnimations().some(animation=>animation.effect?.getTiming().duration===500));
  check(subtopicMotion,'subtopics independently minimize with a 500 ms animation');
  await page.waitForFunction(()=>document.getElementById('studyai-subtopics-content').hidden);
  await page.evaluate(()=>document.getElementById('collapse-subtopics').click());
  await page.waitForFunction(()=>{
    const element=document.getElementById('studyai-subtopics-content');
    return !element.hidden && element.getAnimations().length===0;
  });
  await page.emulateMedia({reducedMotion:'reduce'});

  await page.evaluate(()=>{
    const e=STUDY_DATA.find(x=>x.board==='Cambridge IGCSE'&&
      x.subject==='Mathematics');
    current={board:e.board,grade:e.grade,subject:e.subject,
      topic:e.title,topicId:e.id,component:'All components'};
    renderFilters();
    openTopic(e.title,e.id);
  });
  check(await page.locator('#study.studyai-progress-active').count()===0,
    'Cambridge does not accidentally inherit the Class 9 layout');
  check(await page.locator('#study .studyai-lesson-rail').count()===0,
    'lesson progress rail disappears outside the enabled course');
  check(await page.locator('.studyai-lesson-reader').count()===0,
    'other curricula retain their original note renderer');
  check(errors.length===0,'no JavaScript runtime errors: '+errors.join('; '));
  console.log('CLASS 9 LESSON COMPLETION / PROGRESS RINGS PASS');
})().catch(error=>{
  console.error(error);
  console.error(stderr);
  process.exitCode=1;
}).finally(async()=>{
  if(browser)await browser.close().catch(()=>{});
  server.kill();
  rmSync(dir,{recursive:true,force:true});
});
