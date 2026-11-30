// Pure JavaScript unit checks with a small DOM double; this does not drive a browser.
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const assets=path.join(__dirname,'../app/src/main/assets');
const html=fs.readFileSync(path.join(assets,'index.html'),'utf8');
const elements=new Map();
function element(id){if(!elements.has(id))elements.set(id,{id,value:'',checked:false,textContent:'',innerHTML:'',children:[],dataset:{},events:{},classList:{toggle(){}},addEventListener(name,fn){this.events[name]=fn;},setAttribute(k,v){this[k]=v;},replaceChildren(){this.children=[];},append(child){this.children.push(child);},getBoundingClientRect(){return {left:0,top:0,width:800,height:600};}});return elements.get(id);}
for(const match of html.matchAll(/id="([^"]+)"/g))element(match[1]);
for(const [id,value]of Object.entries({source:'all',operator:'all','map-layer':'gps',threshold:'-110','match-window':'120'}))element(id).value=value;
const context=vm.createContext({console,window:{},document:{body:{classList:{toggle(){}}},getElementById:element,querySelectorAll(){return [];},createElementNS(ns,tag){return element('svg_'+Math.random());}},setTimeout,URL,Blob});
vm.runInContext(fs.readFileSync(path.join(assets,'map-navigation.js'),'utf8'),context,{filename:'map-navigation.js'});
vm.runInContext(fs.readFileSync(path.join(assets,'app.js'),'utf8'),context,{filename:'app.js'});
assert.equal(element('points').textContent,0);
assert.equal(element('captures').textContent,0);
assert.equal(vm.runInContext("num(null)",context),null);
assert.equal(vm.runInContext("num('')",context),null);
assert.equal(vm.runInContext("earfcnFrequency(1200)",context),1805e6);
assert.equal(vm.runInContext("earfcnFrequency(3450)",context),925e6);
assert.equal(vm.runInContext("earfcnFrequency(999999)",context),null);
assert.equal(vm.runInContext("plmn({sib1:{crc_passed:false,plmns:[{mcc:'602',mnc:'01'}]}},'pluto')",context),'Unconfirmed');
assert.match(vm.runInContext("plmn({sib1:{crc_passed:true,plmns:[{mcc:'602',mnc:'01'}]}},'pluto')",context),/Orange Egypt/);
for (const [mnc, name] of Object.entries({'01':'Orange Egypt','02':'Vodafone Egypt','03':'e& Egypt','04':'Telecom Egypt / WE'})) {
  assert.equal(vm.runInContext(`plmn({mcc:'602',mnc:'${mnc}'},'android-telephony')`,context), `${name} [602-${mnc}] (modem)`);
}
assert.equal(vm.runInContext("rows([{source:'android-telephony',lte_cells:[{rsrp_dbm:-90,fresh:false}]}])[0].power",context),null);
assert.equal(vm.runInContext("rows([{source:'pluto',lte_cells:[{rsrp_relative_db:-60,rsrp_dbm:null}]}])[0].power",context),null);
assert.equal(vm.runInContext("esc('<img src=x onerror=alert(1)>')",context),'&lt;img src=x onerror=alert(1)&gt;');
element('demo').onclick();
assert.equal(element('points').textContent,0,'Synthetic display must not increase real survey counts');
assert.equal(element('captures').textContent,0);
assert.ok(element('map').children.length>25,'Demo points should render on the offline coordinate map');
assert.match(element('samples-table').innerHTML,/Synthetic/);
assert.match(element('validation-table').innerHTML,/No matching measurements/);
const homeCell = {technology:'LTE',registered:true,pci:82,earfcn:1300,rsrp_dbm:-99,rsrq_db:-12,fresh:true};
context.window.nativeReading({cells:[homeCell]});
assert.match(element('live-reading').textContent,/PCI 82.*RSRP -99 dBm.*Fresh reading/);
context.window.nativeSurvey({samples:[{schema:'guc-observatory/1',sample_id:'device-test-1',source:'android-telephony',
  survey_scope:'device_test',capture_status:'complete',location:{id:'DEVICE-TEST',name:'Device test'},lte_cells:[homeCell]}]});
assert.match(element('samples-table').innerHTML,/Off-campus test/);
assert.equal(element('points').textContent,0);
assert.equal(element('captures').textContent,0);
assert.doesNotMatch(element('existing').innerHTML,/DEVICE-TEST/);
const observation = (seconds, lon, cellTimestamp, power) => ({
  timestamp_utc:new Date(Date.UTC(2026,10,28,12,0,seconds)).toISOString(), gps_status:'located',
  gps:{latitude:30,longitude:lon,accuracy_m:8,elapsed_realtime_ns:seconds*1e9},
  cells:[{...homeCell,cell_timestamp_ns:cellTimestamp*1e9,rsrp_dbm:power}]
});
const walk = {schema:'guc-observatory/1',sample_id:'walk-1',source:'android-telephony',survey_scope:'campus_walk',
  capture_status:'complete',location:{id:'walk-1',name:'Route test'},phone_observations:[
    observation(10,31.4,10,-90), observation(13,31.4001,10,-90), {gps_status:'waiting_for_fix'}, observation(19,31.4003,19,-115)
  ]};
context.window.nativeSurvey({samples:[walk]});
assert.equal(element('walk-route').value,'walk-1');
assert.match(element('walk-summary').textContent,/3 mapped readings out of 4.*2 with fresh LTE RSRP.*1 weak/);
assert.equal(element('walk-map').children.filter(node=>node.stroke==='#718c83').length,1,'Do not draw a line across a missing GPS fix');
assert.equal(element('points').textContent,0,'Walk data does not count as fixed points');
const grid = {grid_id:'cairo-hex-15-v1',hex_radius_m:15,survey_key:'pilot',survey_name:'Pilot'};
const prior = {...walk,...grid,sample_id:'prior-walk',walk_tiles:{'1:0':{id:'1:0',q:1,r:0,status:'complete'}},
  phone_observations:[{...observation(10,31.4,10,-90),tile_id:'1:0'}]};
context.window.nativeSurvey({samples:[prior]});
context.window.nativeWalkStart({...walk,...grid,sample_id:'active-walk',walk_tiles:{},phone_observations:[]});
context.window.nativeWalkTile({tile:{id:'2:0',q:2,r:0,status:'needs_revisit'}});
assert.match(element('walk-summary').textContent,/1 complete.*1 need revisit.*15 m radius/);
context.window.nativeWalkTile({tile:{id:'2:0',q:2,r:0,status:'complete'},observation:{...observation(19,31.4003,19,-115),tile_id:'2:0'}});
assert.match(element('walk-summary').textContent,/2 complete.*0 need revisit/);
assert.ok(element('walk-map').children.some(node=>node.fill==='#c45b4a'));
context.window.nativeWalkTile({tile:{id:'1:0',q:1,r:0,status:'retake_requested',updated_utc:'2026-11-28T12:01:00Z'},
  change:{tile_id:'1:0',utc:'2026-11-28T12:01:00Z',kind:'retake_requested'}});
assert.match(element('walk-summary').textContent,/1 complete.*1 need revisit/);
assert.ok(element('walk-map').children.some(node=>node['aria-label']==='Tile 1:0, retake requested'&&node.fill==='#a2aeaa'));
console.log('Dashboard checks passed, including hex aggregation, retake transitions, legacy GPS gaps and fixed-point isolation.');

vm.runInContext(fs.readFileSync(path.join(assets,'campus-data.js'),'utf8'),context,{filename:'campus-data.js'});
const campus = context.window.GUC_CAMPUS;
assert.equal(campus.radius,15);
assert.equal(campus.boundary[0].join(','),campus.boundary.at(-1).join(','));
assert.ok(campus.tiles.length>800 && campus.features.some(([kind, ,name])=>kind==='building'&&name==='D3'));
context.window.nativeSurvey({samples:[]});
assert.match(element('walk-summary').textContent,/934 unsampled/);
assert.equal(element('walk-map').viewBox,'0 0 800 600');
const descendants = node => node.children.flatMap(child=>[child,...descendants(child)]);
const campusTile = id => descendants(element('walk-map')).find(node=>node['aria-label']?.startsWith(`Tile ${id},`));
assert.ok(campusTile('1668:-61'));
const localReading = {...observation(10,31.44,10,-90),tile_id:'1668:-61'};
const savedCampus = {...prior,walk_tiles:{'1668:-61':{id:'1668:-61',q:1668,r:-61,status:'complete'}},phone_observations:[localReading]};
context.window.nativeSurvey({samples:[savedCampus]});
campusTile('1668:-61').events.click();
assert.match(element('walk-detail').textContent,/Tile 1668:-61.*Complete.*RSRP -90 dBm.*PCI 82/);
assert.equal(campusTile('1668:-61')['data-selected'],'true');
campusTile('1669:-61').events.pointerenter({pointerType:'mouse'});
assert.match(element('walk-detail').textContent,/Tile 1669:-61.*No readings yet/);
campusTile('1669:-61').events.pointerleave({pointerType:'mouse'});
assert.match(element('walk-detail').textContent,/Tile 1668:-61.*Complete/);
element('campus-zoom-in').onclick();
assert.notEqual(element('walk-map').viewBox,'0 0 800 600');
element('campus-zoom-reset').onclick();
assert.equal(element('walk-map').viewBox,'0 0 800 600');
console.log('Campus map checks passed for offline basemap, full hex grid, hover, pinned details and zoom.');

const map = element('walk-map');
const viewBox = () => map.viewBox.split(' ').map(Number);
const wheel = (x,y,deltaY) => map.events.wheel({clientX:x,clientY:y,deltaY,deltaMode:0,preventDefault(){}});
wheel(240,180,-390);
let [x,y,width,height] = viewBox();
assert.ok(Math.abs(x + width * .3 - 240) < 1e-7 && Math.abs(y + height * .3 - 180) < 1e-7);
assert.equal(campusTile('1668:-61')['data-selected'],'true');
const pointer = (pointerId,clientX,clientY) => ({pointerId,clientX,clientY,button:0});
map.events.pointerdown(pointer(1,320,240));
map.events.pointermove(pointer(1,240,180));
map.events.pointerup(pointer(1,240,180));
assert.ok(viewBox()[0] > x && viewBox()[1] > y);
let blocked = false;
map.events.click({detail:1,preventDefault(){blocked=true;},stopImmediatePropagation(){}});
assert.ok(blocked,'A drag must not click a tile');
element('campus-zoom-reset').onclick();
map.events.pointerdown(pointer(1,300,300));
map.events.pointerdown(pointer(2,500,300));
map.events.pointermove(pointer(2,700,300));
[x,y,width,height] = viewBox();
assert.deepEqual([x,y,width,height],[150,150,400,300]);
map.events.pointerup(pointer(2,700,300));
map.events.pointermove(pointer(1,290,300));
assert.deepEqual(viewBox(),[155,150,400,300],'Lifting one finger must not jump the view');
map.events.pointerup(pointer(1,290,300));
wheel(400,300,-10000);
assert.equal(element('campus-zoom-level').textContent,'6×');
assert.ok(element('campus-zoom-in').disabled);
context.window.nativeSurvey({samples:[savedCampus]});
assert.equal(element('campus-zoom-level').textContent,'6×','Survey updates must preserve the map view');

let now = 0, frameId = 0;
const frames = new Map();
context.window.performance = {now: () => now};
context.window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
context.window.cancelAnimationFrame = id => frames.delete(id);
const frameAt = ms => {
  now = ms;
  const callbacks = [...frames.values()];
  frames.clear();
  callbacks.forEach(callback => callback(ms));
};
element('campus-zoom-reset').onclick();
frameAt(110);
assert.ok(viewBox()[2] > 800/6 && viewBox()[2] < 800,'Fit campus animates intermediate frames');
frameAt(220);
assert.equal(map.viewBox,'0 0 800 600');
vm.runInContext('campusNav.motion = {matches: true}',context);
element('campus-zoom-in').onclick();
assert.equal(element('campus-zoom-level').textContent,'1.4×');
assert.equal(frames.size,0,'Reduced motion zoom must update without scheduling animation');
console.log('Navigation checks passed for wheel anchoring, drag, pinch, bounds, view preservation and reduced motion.');

context.document.addEventListener = () => {};
vm.runInContext(fs.readFileSync(path.join(assets,'live.js'),'utf8'),context,{filename:'live.js'});
const decoded = (power,mncs,passed=true) => ({pci:12,rsrp_dbm:null,rsrp_relative_db:power,rsrq_db:-9,
  sib1:{crc_passed:passed,plmns:mncs.map(mnc=>({mcc:'602',mnc}))}});
context.decoded = [decoded(-70,['01']),decoded(-50,['02','03']),decoded(-38,['04'],false),decoded(null,['09'])];
const ranked = vm.runInContext("snapshotNetworks(decoded, 'pluto')",context);
assert.ok(ranked.indexOf('Vodafone Egypt') < ranked.indexOf('Orange Egypt'));
assert.match(ranked,/e&amp; Egypt/);
assert.match(ranked,/relative dB/);
assert.doesNotMatch(ranked,/dBm|Telecom Egypt/);
assert.match(ranked,/602-09.*Unranked/);
context.walkPair = {phone_observations:[observation(10,31.4,10,-93),observation(14,31.4001,14,-87)]};
for(const [i,item] of context.walkPair.phone_observations.entries()) Object.assign(item.cells[0],{cell_identity:78+i,mcc:'602',mnc:'02'});
assert.equal(vm.runInContext('servingChanges(walkPair).length',context),1);
context.walkPair.phone_observations[1].cells[0].fresh=false;
assert.equal(vm.runInContext('servingChanges(walkPair).length',context),0);
context.walkPair.phone_observations[1].cells[0].fresh=true;
context.walkPair.phone_observations.splice(1,0,{gps_status:'waiting_for_fix'});
assert.equal(vm.runInContext('servingChanges(walkPair).length',context),0);
console.log('Live PLMN ranking, shared identities, uncalibrated units and mapped serving changes passed.');
