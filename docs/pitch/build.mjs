import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const root = process.cwd();
const runtime = process.env.RUNTIME_NODE_MODULES || 'C:/Users/Justin/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules';
process.env.RUNTIME_NODE_MODULES = runtime;
const skill = 'C:/Users/Justin/.codex/plugins/cache/openai-primary-runtime/presentations/26.1011.11113/skills/presentations';
const {Presentation,PresentationFile} = await import(pathToFileURL(path.join(runtime,'@oai/artifact-tool/dist/artifact_tool.mjs')));
const {finalizePresentation,resolvePresentationFont} = await import(pathToFileURL(path.join(skill,'container_tools/artifact_tool_utils.mjs')));
const build = process.env.PITCH_BUILD_DIR || path.join(root,'research/pitch-build');
const output = path.join(root,'docs/pitch/output');
await fs.mkdir(build,{recursive:true}); await fs.mkdir(output,{recursive:true});
const font=resolvePresentationFont({fontFamily:'Aptos'});
const p=Presentation.create({slideSize:{width:1280,height:720}});
const C={ink:'#171717',gray:'#626262',orange:'#D95016',white:'#FFFFFF',light:'#F4F2EE'};
const S={
 yc:'https://www.ycombinator.com/blog/how-to-design-a-better-pitch-deck/',
 seed:'https://www.ycombinator.com/library/2u-how-to-build-your-seed-round-pitch-deck',
 apply:'https://www.ycombinator.com/apply',faq:'https://www.ycombinator.com/faq',
 runway:'https://runway.com/pricing',funding:'https://runway.com/news/runway-series-e-funding',
 luma:'https://lumalabs.ai/learning-hub/ray3-modify-user-guide',lumaPrice:'https://lumalabs.ai/learning-hub/payments-subscriptions',
 adobe:'https://www.adobe.com/products/firefly/plans.html',
 flow:'https://blogs.autodesk.com/media-and-entertainment/2026/09/28/autodesk-flow-studio-pricing-and-subscription-guide/',
 glif:'https://twosmallfish.vc/announcing-our-investment-in-glif-claude-code-for-ai-creatives',glifPrice:'https://glif.app/pricing',
 iab:'https://www.iab.com/news/u-s-digital-video-ad-spend-to-surpass-80b-in-2026/',
 bls:'https://www.bls.gov/ooh/media-and-communication/film-and-video-editors-and-camera-operators.htm',
 world:'https://www.worldlabs.ai/blog/funding-2026',
 creators:'https://www.goldmansachs.com/insights/articles/the-creator-economy-could-approach-half-a-trillion-dollars-by-2027',
 blender:'https://docs.blender.org/manual/en/latest/render/cameras.html',
 unreal:'https://dev.epicgames.com/documentation/en-us/unreal-engine/cinematic-cameras-in-unreal-engine',
};
function text(s,value,x,y,w,h,size=30,color=C.ink,bold=false){
 const a=s.shapes.add({geometry:'textbox',position:{left:x,top:y,width:w,height:h},fill:'none',line:{fill:'none',width:0}});
 a.text=value;a.text.style={typeface:font,fontSize:size,color,bold};return a;
}
function slide(title,notes='',foot=''){
 const s=p.slides.add();s.background.fill=C.white;
 text(s,title,68,58,1144,112,50,C.ink,true);
 text(s,String(p.slides.items.length).padStart(2,'0'),1170,668,45,22,16,C.gray);
 if(foot)text(s,foot,68,650,1080,45,15,C.gray);
 s.speakerNotes.text=notes;return s;
}
function lines(s,items,y=205,size=32){items.forEach((v,i)=>text(s,v,72,y+i*112,1120,92,size,i===0?C.ink:C.gray));}
async function image(s,name,x,y,w,h){const b=await fs.readFile(path.join(root,'docs/pitch/assets',name+'.png'));s.images.add({blob:b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),contentType:'image/png',alt:`Immersift prototype ${name}`,fit:'contain',position:{left:x,top:y,width:w,height:h}});}
function table(s,values,widths,y=190,height=380,size=24){
 const t=s.tables.add({rows:values.length,columns:values[0].length,left:68,top:y,width:1144,height,columnWidths:widths,values});
 t.borders.assign({fill:'#DEDEDE',width:1,style:'solid'});
 for(let r=0;r<values.length;r++)for(let c=0;c<values[0].length;c++){
  const cell=t.getCell(r,c);cell.fill=r===0?C.ink:C.white;
  cell.text.style={typeface:font,fontSize:size,color:r===0?C.white:C.ink,bold:r===0};
 }
 return t;
}
// 01
let s=slide('immersift','Consumer-first AI filmmaking tool. YC Winter 2027 application supporting deck; not affiliated with or accepted into YC. User supplied brand, six years editing experience, student status, and full-time intention.');
text(s,'Direct the shot before\nyou generate it',72,205,550,180,56,C.ink,true);
text(s,'An editable 3D scene for\nAI video creation',72,436,530,105,32,C.gray);
text(s,'YC W27 · October 2026',72,600,600,35,22,C.orange);
await image(s,'editor',657,190,555,380);
// 02
s=slide('Realistic images. Unintentional camera work.',
 'Founder observation, not a quantified market finding: generated footage may look realistic while framing and camera motion fail to express the intended shot. Do not assert that every model centers its subject or that all controls are presets. Competitors support camera/character controls; see appendix. No measured retry reduction is claimed.');
text(s,'A creator knows the shot.\nA prompt leaves its execution uncertain.',72,210,1100,160,45,C.ink,true);
text(s,'When framing or movement misses the intent,\ncreators may have to prompt and generate again.',72,420,1090,135,33,C.gray);
text(s,'The problem: revising a shot while preserving its intent',72,585,1090,50,28,C.orange);
// 03
s=slide('Stage → direct → generate',
 'Images are actual extracted frames from the same locally saved Comp project: guideAssetId and outputAssetId in data/studio/projects/d05d62f4-2c95-44f4-96df-e92b347d7c01.json. They illustrate a prototype transformation, not a comparative benchmark or guarantee of geometry/camera fidelity. Product supports editable transforms, motion blocks, camera keys, and guide export. Show the live demo separately to demonstrate revisions.',
 'Actual saved prototype frames · Output follows a motion guide; exact fidelity is not guaranteed');
await image(s,'guide',68,200,550,309);await image(s,'output',662,200,550,309);
text(s,'Editable scene supplies the guide',72,535,548,70,27,C.ink,true);
text(s,'Generation supplies the appearance',666,535,545,70,27,C.ink,true);
// 04
s=slide('Built for the individual creator',
 'Initial customer segment is a hypothesis approved by the founder: individual creators rather than agency procurement. Focus on people already experimenting with AI video who want repeatable camera and performance direction. No interviews, active-user counts, retention, or paid demand were supplied.');
lines(s,['First: creators already making AI short films and visual stories.','Use your phone to direct the camera and perform as a character.','Vision: appear as yourself inside the scene you create.']);
text(s,'Personal likeness insertion is a planned capability',72,596,1110,40,23,C.orange);
// 05
s=slide('AI creation already has a large audience',
 `Runway self-reports "Trusted by 60M+ creators" on its pricing page, accessed 2026-10-12. This is a company-reported reach claim, not active, paying, video-only, or unique market users. Its Standard plan is US$12/month billed annually with 625 monthly credits. Source: ${S.runway}. Competitor adoption and pricing indicate category demand, not demand for Immersift.`,
 'Source: Runway pricing · Company-reported reach; not active or paying customers');
text(s,'60M+',72,205,690,155,126,C.orange,true);
text(s,'creators reported by Runway',78,385,1080,65,40,C.ink,true);
text(s,'The opportunity is a better way to direct the shot.\nImmersift still needs to prove willingness to pay.',78,502,1080,110,31,C.gray);
// 06
s=slide('A consumer subscription can support scale',
 `Illustrative revenue scenarios, not TAM, forecasts, obtainable market, or estimated willingness to pay. Model assumes US$20 monthly editor price, 12 months paid, and excludes generation revenue, churn, tax, discounts, and costs. 100,000 x 20 x 12 = US$24M; 1,000,000 x 20 x 12 = US$240M. Independent audience anchor: BLS reports 72,000 U.S. editor/camera-operator jobs in 2025, a professional segment only, not the global consumer creator count. Source: ${S.bls}. The larger worldwide consumer addressable population is not established by the available evidence.`,
 'Illustrative scale scenarios · US$20/month assumption · Not a market-size estimate or forecast');
text(s,'100,000 subscribers',72,212,540,70,40,C.ink,true);
text(s,'US$24M / year',72,300,570,90,55,C.orange,true);
text(s,'1,000,000 subscribers',668,212,548,70,40,C.ink,true);
text(s,'US$240M / year',668,300,548,90,55,C.orange,true);
text(s,'Next: validate the reachable creator segment\nand the price they will actually pay.',72,470,1138,116,32,C.gray);
// 07
s=slide('Control is becoming the competitive battleground',
 `Non-exhaustive workflow comparison based on official product descriptions, not hands-on feature benchmarking. Runway: ${S.runway}. Luma: ${S.luma}. Firefly: ${S.adobe}. Flow Studio: ${S.flow}. Glif: ${S.glif}. No unsupported absence claims or all-checkmark matrix. Immersift uses third-party generation; exact output adherence is unproven.`,
 'Official product descriptions · Detailed prices and controls in the appendix');
table(s,[['Alternative','Existing strength','Immersift focus'],['Runway / Luma','Generation and reference controls','Editable scene as the baseline'],['Adobe / Glif','Creative tools and AI workflows','Direct shot staging'],['Autodesk Flow Studio','3D editor and motion capture','Consumer camera + actor workflow']],[300,412,432],200,320,24);
text(s,'Our bet: making scene control simple enough for everyday creators.',72,562,1132,78,30,C.orange,true);
// 08
s=slide('Subscription + metered generation',
 'Business model approved by founder. Editor subscription and separately metered generation are proposed, not currently launched billing. Test subscription prices with users; US$20/month used only for scenario arithmetic. Charge generation to cover provider, retry, storage, payment, and support costs. Paid production jobs use third-party providers and are not unlimited.');
text(s,'Subscribe to direct',72,212,1060,65,42,C.ink,true);
text(s,'Scene editing, camera work, reusable projects and saved takes.',72,300,1100,90,30,C.gray);
text(s,'Pay for what you generate',72,438,1090,65,42,C.orange,true);
text(s,'Meter generation separately to keep heavy usage sustainable.',72,530,1110,88,30,C.gray);
// 09
s=slide('A prototype to test the core workflow',
 'Repository evidence as of 2026-10-12: editable scenes/camera keys/animation and saved local generation guide/output present. Phone camera and Character POV are implemented, but docs/phone-camera.md and README.md state physical-device acceptance remains required. Character generation docs do not support photo-based character likeness, facial animation, or validated identity insertion. User says idea began this month; repository includes September artifacts, so no unverifiable one-month development-speed claim appears. No user/traction figures provided.',
 'Prototype progress · Customer traction not yet established');
text(s,'Built',72,205,290,55,32,C.orange,true);
text(s,'Editable scenes, camera tracks,\nguides and generated video.',72,275,570,110,30,C.ink,true);
text(s,'Next validation',72,436,500,55,32,C.orange,true);
text(s,'Physical phone capture, likeness\ninsertion and paid demand.',72,509,570,110,30,C.gray);
await image(s,'phone-controls',677,201,535,386);
// 10
s=slide('Earn the first creators through the demo',
 'Proposed customer acquisition/validation plan, not existing outcomes. Targets: recruit 20 individual creators for interviews and pilots; observe first shot, time-to-result, retries, and return usage; seek first paid subscriptions. Numbers are targets, not traction or forecasts. Acquire through founder editing portfolio and short demo posts plus direct creator outreach. No messages have been sent on user behalf.');
lines(s,['Show the scene, the camera move and the generated shot.','Recruit 20 creators to make a real scene with Immersift.','Measure completed shots, repeat use and paid conversion.']);
text(s,'Initial channels: editing portfolio, creator communities and demo videos',72,589,1110,42,24,C.orange);
// 11
s=slide('Six years behind the edit',
 'Founder supplied six years of video-editing experience. Name, school, showreel and client credits were not provided; do not invent them. The founder intends to show editing work on screen; attach an actual portfolio/showreel separately when supplied. Student today; intends to pursue Immersift full-time. The quoted idea is paraphrased from user observations, not a measured customer quote.');
text(s,'6 years',72,205,1060,150,110,C.orange,true);
text(s,'of video-editing experience',76,380,1100,65,43,C.ink,true);
text(s,'The insight: realism needs intentional framing\nand camera movement to become a convincing shot.',76,486,1090,126,35,C.gray);
// 12
s=slide('YC W27: prove creators want to direct',
 `Founder currently attends school and intends to pursue this full-time. Specific leave/graduation date not supplied. YC accepts applications from students and expects full-time work during the batch and afterwards if accepted: ${S.faq}. W27 runs January–March 2027 in San Francisco: ${S.apply}. Milestones below are proposed, not completed. No external fundraising amount has been specified.`,
 'Currently a student · Intention: pursue Immersift full-time');
lines(s,['Ship a reliable consumer camera-and-scene workflow.','Validate personal performance and likeness insertion.','Win repeat creators and the first paying subscribers.']);
// 13
s=slide('Appendix · Competitor pricing',
 `Accessed 2026-10-12. Runway Standard US$12/month billed annually, 625 monthly credits: ${S.runway}. Luma Dream Machine Plus web US$29.99/month, 10,000 credits; API separate: ${S.lumaPrice}. Flow Studio Lite US$10/month monthly or US$7 annual equivalent, 2,100 credits: ${S.flow}. Adobe returned locale-specific EUR prices, Standard EUR11.35 monthly incl. VAT, 2,000 credits: ${S.adobe}. Do not silently convert currency or compare non-equivalent credits as identical outputs. Glif pricing endpoint inaccessible to extraction: ${S.glifPrice}; no number asserted.`,
 'Prices checked Oct 12, 2026 · Credits are not comparable across providers · Taxes/terms differ');
table(s,[['Product / plan','Listed price','Included usage'],['Runway Standard','US$12/mo · annual billing','625 credits / month'],['Luma Plus · web','US$29.99/mo','10,000 credits / month'],['Flow Studio Lite','US$10/mo · monthly billing','2,100 credits / month'],['Firefly Standard','€11.35/mo · VAT included','2,000 credits / month'],['Glif','Not verified','No numeric claim']],[350,434,360],183,430,24);
// 14
s=slide('Appendix · Competing workflows',
 `Official capabilities, not exhaustive or proof of feature absence. Runway ${S.runway}; Luma ${S.luma}; Adobe ${S.adobe}; Autodesk ${S.flow}; Glif ${S.glif}. Blender cameras: ${S.blender}. Unreal cinematic cameras: ${S.unreal}. Blender and Unreal are editable traditional 3D production alternatives; their paid/licensing terms are not evaluated here.`,
 'Evaluate identical shot briefs before claiming an advantage in fidelity, speed or cost');
table(s,[['Tool','Workflow to benchmark'],['Runway','Creative generation, references and agentic collaboration'],['Luma','Video modification, start/end keyframes, character references'],['Adobe Firefly','Generation and editing within a broader creative workflow'],['Autodesk Flow Studio','3D editor, AI rigging, motion capture and scene export'],['Glif','AI creative workflows and multimedia generation'],['Blender / Unreal','Direct 3D staging, animation and camera control']],[355,789],180,440,23);
// 15
s=slide('Appendix · Market evidence',
 `Sources accessed 2026-10-12. Goldman Sachs April 19, 2023 estimate of 50M global creators: ${S.creators}. This includes creators outside video, is a historical estimate, and does not establish qualified buyers or 2026 audience size. BLS 2025 total 72,000 editor/camera-operator jobs: ${S.bls}. IAB 2026 U.S. digital-video advertising forecast over US$80B, 11% growth, May 5, 2026: ${S.iab}. Runway February 10, 2026 Series E US$315M: ${S.funding}. World Labs February 18, 2026 US$1B new funding: ${S.world}. These are different measures and must not be added or presented as software TAM.`,
 'Employment, advertising spend and funding describe different markets; none establishes consumer TAM');
table(s,[['Evidence','Number','Meaning'],['Global creators · Goldman Sachs','50M · 2023 estimate','All creator types; historical'],['U.S. editors + camera operators','72,000 jobs · 2025','Professional segment only'],['U.S. digital video ad spend','>US$80B · 2026 forecast','Downstream demand context'],['Runway Series E','US$315M · Feb 2026','Competitive capital'],['World Labs new funding','US$1B · Feb 2026','Spatial generation investment']],[438,340,366],185,395,23);
text(s,'Immersift’s eligible consumer audience still needs validation.',72,598,1100,45,26,C.orange,true);
// 16
s=slide('Appendix · Subscription economics',
 'Scenario arithmetic assumes US$20/month x 12 paid months per subscriber. No churn, discounts, acquisition costs, taxes or operating costs included. Generation revenue and provider costs excluded. Not a forecast or TAM. Gross-profit calculation for generation: generation fees minus provider costs, failed/retry charges, storage and delivery, payments and support. Subscription income is recurring only if users retain; generation usage is separate variable revenue.');
table(s,[['Paid subscribers · scenario','Annual subscription revenue'],['10,000','US$2.4M'],['100,000','US$24M'],['1,000,000','US$240M']],[650,494],195,280,28);
text(s,'Generation contribution = fees − provider, retry and delivery costs',72,511,1100,65,27,C.ink,true);
text(s,'US$20/month is a test assumption; no price or margin is validated.',72,596,1100,43,24,C.gray);
// 17
s=slide('Appendix · What must be proven next',
 'Product claims are limited by repository documentation and user statements. Phone tracking maps phone pose to virtual camera/character, not full-body capture or identity reconstruction. Likeness insertion is a desired capability, not documented working feature. Proposed validation: same shot brief, multiple runs per workflow, median time/cost and usable rate, participant intent ratings. No physical-device or comparative live success is claimed.');
table(s,[['Question','Evidence needed'],['Does the shot follow intent?','Same brief; compare framing, motion and usable output rate'],['Does phone control feel natural?','Physical iPhone trials, latency and recorded take review'],['Can users perform as themselves?','Likeness/performance tests; consent and identity fidelity'],['Will creators keep paying?','Cohort retention, repeated exports and paid conversion']],[480,664],190,360,24);
text(s,'Potential advantage: reusable scene intent and embodied direction.',72,585,1100,52,28,C.orange,true);
// 18
s=slide('Appendix · Research sources',
 Object.entries(S).map(([k,v])=>`${k}: ${v}`).join('\n')+'\nAccessed 2026-10-12. Market methodology: do not count all Runway creators as eligible consumers, double-count professional jobs, or equate ad spend/funding with software TAM. Private company revenue and valuation not disclosed by the cited primary sources are omitted. YC seed library content was not extractable; design guidance was directly readable.',
 'Full URLs and claim definitions are included in slide notes · Research date: Oct 12, 2026');
lines(s,['YC: deck design, application and founder commitment.','Product sources: Runway, Luma, Adobe, Autodesk and Glif.','Market sources: Goldman Sachs, BLS, IAB and company announcements.'],195,29);
text(s,'Evidence policy: official sources, dated figures, explicit assumptions.',72,570,1130,70,30,C.orange,true);

await fs.writeFile(path.join(root,'docs/pitch/sources.json'),JSON.stringify({asOf:'2026-10-12',sources:S,assumptions:{priceUSDPerMonth:20,scenarioSubscribers:[10000,100000,1000000],acquisitionPilotTarget:20},unverified:['consumer TAM','traction','likeness insertion','physical phone acceptance','founder name and portfolio','generation margins']},null,2)+'\n');
for(const [i,s] of p.slides.items.entries()){
 const blob=await p.export({slide:s,format:'png',scale:1});
 await fs.writeFile(path.join(build,`slide-${String(i+1).padStart(2,'0')}.png`),new Uint8Array(await blob.arrayBuffer()));
}
const candidatePath=path.join(build,'candidate.pptx');
await (await PresentationFile.exportPptx(p)).save(candidatePath);
let finalPath=path.join(output,'Immersift-YC-W27.pptx');
for(let revision=2;await fs.access(finalPath).then(()=>true,()=>false);revision++)finalPath=path.join(output,`Immersift-YC-W27-v${revision}.pptx`);
const result=await finalizePresentation({workspaceDir:root,candidatePath,finalPath,explicitTotalSlideCount:18,requiredNativeTableOwnerSlides:[7,13,14,15,16,17],fontPolicy:{basis:'design',families:[font]},pythonExecutable:'C:/Users/Justin/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe',integrityValidatorPath:path.join(skill,'container_tools/inspect_presentation_package_integrity.py'),layoutValidatorPath:path.join(skill,'container_tools/inspect_presentation_layout_geometry.py'),layoutArgs:['--expected-slide-size-emu','12192000,6858000','--validate-bullet-geometry','--validate-heading-fit',...[7,13,14,15,16,17].flatMap(n=>['--require-native-table-slide',String(n)])],verifyArtifactToolImport:true,receiptPath:path.join(build,'validation.json')});
console.log(JSON.stringify(result));
console.log('Exported 12-slide pitch + 6-slide appendix.');
