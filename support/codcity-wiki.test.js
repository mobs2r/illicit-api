'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
function fixture(){
  const controls={wikiSearch:{value:''},wikiCategoryFilter:{value:'Cod.City'},wikiRarityFilter:{value:'all',options:[{},{}]},wikiCount:{},wikiContent:{innerHTML:'',querySelectorAll:()=>[],insertAdjacentHTML(_position,text){this.innerHTML+=text;}}};
  const context=vm.createContext({URLSearchParams,document:{getElementById:id=>controls[id]},ALL_ITEMS:[],codcityCatalog:{items:Array.from({length:1072},(_,i)=>({id:`codcity:skin:mp5k:item${i}`,name:`MP5K ${i}`,type:'codcity_skin',slot:'weapon:mp5k',rarity:'Rare'}))},wikiPage:0,WIKI_PAGE_SIZE:96,
    escapeHtml:v=>String(v).replace(/[<>&"']/g,'_'),isWikiVisibleItem:()=>true,itemCategory:i=>i.category,displayRarity:i=>i.rarity,codcityArtSvg:()=>'<svg></svg>',codcityRarityColor:()=> '#abcdef',codcityStatLabel:v=>v,rarityBadge:()=>'',codcityPreviewOrigin:'https://www.cod.city',installInventoryInspector(){}});
  for(const [a,b] of [['function codcityWikiCardHtml(', 'function renderItemWiki('],['function renderItemWiki(', 'async function loadPublicItemData(']])vm.runInContext(html.slice(html.indexOf(a),html.indexOf(b)),context);
  return {context,controls};
}
test('Cod.City wiki includes every catalog entry but draws only one bounded page',()=>{
  const {context,controls}=fixture();context.renderItemWiki();assert.equal(controls.wikiCount.textContent,'1072 items');
  assert.equal((controls.wikiContent.innerHTML.match(/data-wiki-item=/g)||[]).length,96);assert.match(controls.wikiContent.innerHTML,/aria-label="Wiki pages"/);
  controls.wikiSearch.value='MP5K 1071';context.renderItemWiki();assert.equal(controls.wikiCount.textContent,'1 item');assert.match(controls.wikiContent.innerHTML,/MP5K 1071/);
});
test('wiki inspects actual loadout assets and distinguishes developer-exclusive items',()=>{
  const {context}=fixture();const result=context.codcityWikiDetails({id:'codcity:cape:developer_spectrum',name:'Developer Spectrum Cape',slot:'cape',game_id:'developer-spectrum',developer_only:true});
  assert.match(result,/cape=developer-spectrum/);assert.match(result,/Developer exclusive/);assert.match(result,/Account-bound/);assert.doesNotMatch(result,/data-item-action="(auction|shop)"/);
  assert.match(html,/option value="Cod.City"/);
});
test('namespaced Cod.City wiki links survive query and path routing',()=>{
  let href='https://omerta.chat/?wiki=codcity%3Acape%3Adeveloper_spectrum';
  const context=vm.createContext({URL,window:{location:{get href(){return href;}}}});
  vm.runInContext(html.slice(html.indexOf('function requestedItemRoute()'),html.indexOf('function requestedChasterStrikeRoute()')),context);
  assert.equal(context.requestedItemRoute().itemId,'codcity:cape:developer_spectrum');
  href='https://omerta.chat/wiki/codcity%3Askin%3Amp5k%3Agold';assert.equal(context.requestedItemRoute().itemId,'codcity:skin:mp5k:gold');
});
test('catalog identity is ready before optional preview artwork finishes loading',async()=>{
  const byId=new Map();let releaseArtwork;
  const context=vm.createContext({URL,codcityCatalog:null,codcityCatalogRequest:null,codcityCatalogById:byId,codcityPreviewOrigin:'',codcityPreviewCatalog:null,API_BASE:'https://api.test',AbortSignal,
    document:{getElementById:()=>({style:{display:'none'}})},fetch:async url=>url.startsWith('https://api.test')?{ok:true,json:async()=>({items:[{id:'codcity:cape:developer_spectrum',name:'Developer Spectrum Cape',developer_only:true}],preview_origin:'https://www.cod.city'})}:new Promise(resolve=>{releaseArtwork=resolve;})});
  vm.runInContext(html.slice(html.indexOf('function loadCodcityCatalog('),html.indexOf('function codcityItemFromId(')),context);
  const loading=context.loadCodcityCatalog();
  for(let i=0;i<8&&!releaseArtwork;i++)await Promise.resolve();
  await context.loadCodcityCatalog();assert.equal(byId.get('codcity:cape:developer_spectrum').developer_only,true);
  releaseArtwork({ok:false});await loading;
});
