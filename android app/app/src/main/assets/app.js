'use strict';
const $ = id => document.getElementById(id);
const native = typeof Native !== 'undefined';
document.body.classList.toggle('desktop', !native);
let survey = window.INITIAL_SURVEY || {schema:'guc-observatory/1',samples:[]};
let radio = {}, selected = null, activeWalk = null, selectedWalkTile = null;
let campusUnitsPerMeter = 0;
const campusNav = new CampusMapNavigation($('walk-map'), updateCampusScale);
const list = value => Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : [];
const esc = value => String(value ?? '—').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const fmt = (value,digits=1) => num(value) === null ? '—' : value.toFixed(digits);
const median = values => {const a=values.filter(v=>num(v)!==null).sort((a,b)=>a-b);return a.length ? (a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2 : null;};
const time = s => Date.parse(s.capture_start_utc || s.created_utc || '');
const complete = s => s.capture_status === 'complete';
const operatorNames = {'602-01':'Orange Egypt','602-02':'Vodafone Egypt','602-03':'e& Egypt','602-04':'Telecom Egypt / WE'};
const namedPlmn = code => operatorNames[code] ? `${operatorNames[code]} [${code}]` : code;

function networkCodes(cell, source) {
  const identities = source === 'android-telephony' ? [cell] : cell.sib1?.crc_passed ? list(cell.sib1.plmns) : [];
  return [...new Set(identities.filter(p => p && /^\d{3}$/.test(p.mcc) && /^\d{2,3}$/.test(p.mnc)).map(p => p.mcc + '-' + p.mnc))];
}

function brand(code) {
  // Vodafone mark from Simple Icons 13.0.0 (CC0). The other labels are text.
  const marks = {'602-01':'orange', '602-03':'e&', '602-04':'WE'};
  const mark = code === '602-02' ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#e60000" d="M12 0A12 12 0 0 0 0 12A12 12 0 0 0 12 24A12 12 0 0 0 24 12A12 12 0 0 0 12 0M16.25 1.12C16.57 1.12 16.9 1.15 17.11 1.22C14.94 1.67 13.21 3.69 13.22 6C13.22 6.05 13.22 6.11 13.23 6.17C16.87 7.06 18.5 9.25 18.5 12.28C18.54 15.31 16.14 18.64 12.09 18.65C8.82 18.66 5.41 15.86 5.39 11.37C5.38 8.4 7 5.54 9.04 3.85C11.04 2.19 13.77 1.13 16.25 1.12Z"/></svg>' : marks[code] || 'PLMN';
  return '<span aria-hidden="true" class="operator-mark op-' + esc(code) + '">' + mark + '</span>';
}

function networkCard(code, value, unit, note) {
  const grade = value === null || unit !== 'dBm' ? '' : value >= -95 ? 'Strong' : value >= -110 ? 'Moderate' : 'Weak';
  return '<div class="network-row">' + brand(code) + '<div class="network-info"><strong>' + esc(operatorNames[code] || code) +
    '</strong><small>' + esc(note) + '</small></div><div class="network-value"><strong>' +
    (value === null ? 'Unranked' : fmt(value) + ' <small>' + esc(unit) + '</small>') + '</strong><small>' +
    (grade || (unit === 'relative dB' ? 'Relative RSRP' : '')) + '</small></div></div>';
}

function coverageSummary(rs) {
  const groups = new Map();
  for (const row of rs) {
    if (row.s.source === 'android-telephony' && !row.c.fresh) continue;
    for (const code of networkCodes(row.c, row.s.source)) {
      if (!groups.has(code)) groups.set(code, new Map());
      const points = groups.get(code), id = row.s.location.id;
      if (!points.has(id)) points.set(id, []);
      if (row.power !== null) points.get(id).push(row.power);
    }
  }
  const scores = [...groups].map(([code, points]) => {
    const levels = [...points.values()].map(median).filter(v => v !== null);
    return {code, value:median(levels), n:levels.length, seen:points.size};
  }).sort((a,b) => (b.value ?? -Infinity) - (a.value ?? -Infinity) || a.code.localeCompare(b.code));
  return scores.map(x => networkCard(x.code, x.value, 'dBm', x.code + ' · ' + x.n + '/' + x.seen + ' points with comparable RSRP')).join('') ||
    '<p class="muted">No identified LTE network in these fixed-point readings yet.</p>';
}

function servingChanges(route) {
  const changes = [];
  let last = null;
  for (const p of routePoints(route)) {
    const c = p.cell, code = c && networkCodes(c,'android-telephony')[0];
    const accurate = num(p.gps.accuracy_m) !== null && p.gps.accuracy_m > 0 && p.gps.accuracy_m <= 20;
    if (!code || !accurate || p.power === null || num(c.cell_identity) === null) {last = null; continue;}
    if (last && last.code === code && last.p.index + 1 === p.index && p.time > last.p.time &&
        p.time - last.p.time <= 10000 && c.cell_timestamp_ns > last.p.cell.cell_timestamp_ns &&
        c.cell_identity !== last.p.cell.cell_identity) {
      changes.push({point:p, from:last.p.cell.cell_identity, to:c.cell_identity, code});
    }
    last = {p, code};
  }
  return changes;
}

function changePin(draw, change, x, y, parent) {
  const label = 'Serving cell changed · ' + (operatorNames[change.code] || change.code) + ' · ' + change.from + ' → ' + change.to +
    '. First fix on the new cell. Handover or idle reselection is possible.';
  const marker = draw('circle',{cx:x,cy:y,r:5,fill:'#542a84',stroke:'white','stroke-width':2,tabindex:0,
    role:'button','aria-label':label},null,parent);
  draw('title',{},label,marker);
  const show = () => {$('tile-more').open = true; $('walk-detail').textContent = label; $('tile-network').innerHTML=''; $('retake-tile').hidden=true; $('tile-history').hidden=true;};
  marker.addEventListener('click',show);
  marker.addEventListener('keydown',e => {if(e.key==='Enter'||e.key===' '){e.preventDefault();show();}});
}

function plmn(cell,source) {
  if(source==='android-telephony') return cell.mcc && cell.mnc ? `${namedPlmn(cell.mcc+'-'+cell.mnc)} (modem)` : 'Unconfirmed';
  if(!cell.sib1?.crc_passed) return 'Unconfirmed';
  const ps=list(cell.sib1?.plmns);return ps.length?ps.map(p=>namedPlmn(`${p.mcc}-${p.mnc}`)).join(', '):'Unconfirmed';
}
function rows(samples) {
  return samples.flatMap(s=>{
    const cells=list(s.lte_cells);
    return (cells.length?cells:[{}]).map(c=>({s,c,op:plmn(c,s.source),
      power:s.source==='android-telephony' && !c.fresh ? null : num(c.rsrp_dbm),
      frequency:num(s.receiver?.center_frequency_hz) ?? earfcnFrequency(c.earfcn)}));
  });
}
// TS 36.101 FDD downlink EARFCN mapping for common bands. Unknown bands stay null.
function earfcnFrequency(n) {
  if(num(n)===null)return null;
  const bands=[[0,599,2110,0],[600,1199,1930,600],[1200,1949,1805,1200],[1950,2399,2110,1950],
    [2400,2649,869,2400],[2750,3449,2620,2750],[3450,3799,925,3450],[6150,6449,791,6150],
    [9210,9659,758,9210],[37750,38249,2570,37750],[38650,39649,2300,38650],[39650,41589,2496,39650]];
  const band=bands.find(b=>n>=b[0]&&n<=b[1]);return band?(band[2]+.1*(n-band[3]))*1e6:null;
}
function identity(row) {const codes=row.c.mcc&&row.c.mnc?[row.c.mcc+'-'+row.c.mnc]:list(row.c.sib1?.plmns).map(p=>p.mcc+'-'+p.mnc);return `${row.frequency??'?'}:${row.c.pci??'?'}:${codes.sort().join(',')||'?'}:${row.c.cell_identity??row.c.sib1?.cell_identity??'?'}`;}
function status(text){$('status').textContent=text;}
const isDeviceTest = sample => sample.survey_scope === 'device_test';
const isWalk = sample => sample.survey_scope === 'campus_walk';
const campusSamples = () => list(survey.samples).filter(sample => !isDeviceTest(sample) && !isWalk(sample));
function activeSamples(){return campusSamples().filter(s=>($('show-demo').checked||!s.synthetic)&&($('source').value==='all'||s.source===$('source').value));}
function activeRows(){return rows(activeSamples()).filter(r=>$('operator').value==='all'||r.op===$('operator').value);}
function sampleRows() {
  const tests = rows(list(survey.samples).filter(isDeviceTest));
  return [...tests, ...activeRows()].sort((a, b) => time(b.s) - time(a.s));
}
function table(headers,data,attributes='') {
  return `<table ${attributes}><thead><tr>${headers.map(h=>`<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${data.length?data.join(''):`<tr><td colspan="${headers.length}">No matching measurements.</td></tr>`}</tbody></table>`;
}
function setOptions(select,options){const old=select.value;select.innerHTML=options.map(([v,t])=>`<option value="${esc(v)}">${esc(t)}</option>`).join('');if(options.some(o=>o[0]===old))select.value=old;}
function reloadOptions(){
  setOptions($('operator'),[['all','All PLMNs'],...Array.from(new Set(rows(campusSamples()).map(r=>r.op))).sort().map(x=>[x,x])]);
  const frames=Array.from(new Set(campusSamples().filter(s=>num(s.location?.map_x)!==null&&num(s.location?.map_y)!==null).map(s=>`${s.location.building||''}|${s.location.floor||''}`)));
  setOptions($('map-layer'),[['gps','Geographic coordinates'],...frames.map(f=>['indoor:'+f,'Indoor: '+f.replace('|',' / floor ')])]);
  const points=new Map();for(const s of campusSamples())if(s.location)points.set(s.location.id,s.location);
  setOptions($('existing'),[['','New fixed point'],...Array.from(points.values()).map(l=>[l.id,`${l.id} · ${l.name}`])]);
}
function render(){
  const real=campusSamples().filter(s=>!s.synthetic), rr=rows(real), selectedRows=activeRows();
  $('points').textContent=new Set(real.map(s=>s.location?.id)).size;
  $('captures').textContent=real.filter(complete).length;
  $('cells').textContent=new Set(rr.filter(r=>num(r.c.pci)!==null).map(identity)).size;
  const powers=new Map();for(const r of rr)if(r.power!==null){const key=r.s.location.id;if(!powers.has(key))powers.set(key,[]);powers.get(key).push(r.power);}
  $('weak').textContent=Array.from(powers.values()).filter(p=>median(p)<Number($('threshold').value)).length;
  $('coverage-networks').innerHTML = coverageSummary(selectedRows);
  renderMap(selectedRows);renderCompleteness(activeSamples());renderSamples(sampleRows());renderValidation();
  refreshWalkRoutes();
}

function walkRoutes() {
  const saved = list(survey.samples).filter(isWalk).filter(route => route.sample_id !== activeWalk?.sample_id);
  saved.sort((a, b) => time(b) - time(a));
  return activeWalk ? [activeWalk, ...saved] : saved;
}

function refreshWalkRoutes(selectedId) {
  const select = $('walk-route');
  const routes = walkRoutes();
  const preferred = selectedId || select.value;
  setOptions(select, routes.length ? routes.map(route => [route.sample_id,
    `${route.location.name} · ${(route.capture_start_utc || route.created_utc || '').slice(0, 16).replace('T',' ')} UTC`]) : [['', 'No saved walks']]);
  select.value = routes.some(route => route.sample_id === preferred) ? preferred : (routes[0]?.sample_id || '');
  renderWalk();
}

function walkCell(observation) {
  const registered = list(observation.cells).filter(cell => cell.registered);
  const primary = registered.filter(cell => cell.connection_status === 1);
  return primary.length === 1 ? primary[0] : registered.length === 1 ? registered[0] : null;
}

function routePoints(route) {
  const seen = new Set();
  return list(route?.phone_observations).map((observation, index) => {
    const gps = observation.gps;
    if (observation.gps_status !== 'located' || num(gps?.latitude) === null || num(gps?.longitude) === null ||
        Math.abs(gps.latitude) > 90 || Math.abs(gps.longitude) > 180) return null;
    const cell = walkCell(observation);
    const modemTime = num(cell?.cell_timestamp_ns), fixTime = num(gps.elapsed_realtime_ns);
    const observationKey = cell ? [modemTime, cell.cell_identity, cell.earfcn, cell.pci].join(':') : '';
    const paired = cell?.technology === 'LTE' && cell.fresh && num(cell.rsrp_dbm) !== null &&
      modemTime !== null && fixTime !== null && Math.abs(modemTime - fixTime) <= 5e9 && !seen.has(observationKey);
    if (paired) seen.add(observationKey);
    return {index, gps, cell, power: paired ? cell.rsrp_dbm : null, time: Date.parse(observation.timestamp_utc)};
  }).filter(Boolean);
}

function renderHexWalk(route, draw) {
  const locations = new Map(), readings = new Map(), history = new Map();
  const surveyWalks = route ? walkRoutes().filter(walk => walk.grid_id === route.grid_id && walk.survey_key === route.survey_key) : [];
  for (const walk of surveyWalks) {
    for (const tile of Object.values(walk.walk_tiles || {})) {
      if (!tile || !Number.isSafeInteger(tile.q) || !Number.isSafeInteger(tile.r)) continue;
      const key = `${tile.q}:${tile.r}`;
      const rawTime = Date.parse(tile.updated_utc || walk.capture_start_utc || walk.created_utc || '');
      const stamp = Number.isFinite(rawTime) ? rawTime : 0;
      const previous = locations.get(key);
      if (!previous || stamp > previous.stamp || (stamp === previous.stamp && tile.status === 'retake_requested'))
        locations.set(key, {...tile, stamp});
    }
    for (const reading of list(walk.phone_observations)) {
      const previous = readings.get(reading.tile_id);
      if (reading.tile_id && (!previous || Date.parse(reading.timestamp_utc) > Date.parse(previous.timestamp_utc)))
        readings.set(reading.tile_id, reading);
    }
    for (const event of list(walk.tile_history)) {
      if (!history.has(event.tile_id)) history.set(event.tile_id, []);
      history.get(event.tile_id).push(event);
    }
  }
  if (window.GUC_CAMPUS) {
    renderCampus(route, draw, locations, readings, history);
    return;
  }
  const observed = [...locations.values()];
  if (!observed.length) {
    draw('text', {x:400,y:230,'text-anchor':'middle',fill:'#607468'}, 'No tiles recorded yet');
    $('walk-summary').textContent = 'A tile needs an accurate GPS fix and a fresh serving cell reading.';
    return;
  }

  const completeCount = observed.filter(tile => tile.status === 'complete').length;
  const directions = [[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]];
  // Cap the optional context layer. Saved tiles always remain visible.
  let neighborCount = 0;
  for (const tile of observed) {
    for (const [dq,dr] of directions) {
      if (neighborCount >= 180) break;
      const q = tile.q + dq, r = tile.r + dr, id = `${q}:${r}`;
      if (locations.has(id)) continue;
      locations.set(id, {id,q,r,status:'unsampled'});
      neighborCount++;
    }
    if (neighborCount >= 180) break;
  }
  const radius = route.hex_radius_m;
  const projected = [...locations.values()].map(tile => ({tile,
    x:Math.sqrt(3)*radius*(tile.q + tile.r/2), y:-1.5*radius*tile.r}));
  const minX = Math.min(...projected.map(p=>p.x)), maxX = Math.max(...projected.map(p=>p.x));
  const minY = Math.min(...projected.map(p=>p.y)), maxY = Math.max(...projected.map(p=>p.y));
  const scale = Math.min(720/(maxX-minX+2*radius), 390/(maxY-minY+2*radius));
  for (const point of projected) {
    const {tile} = point;
    const reading = readings.get(tile.id), cell = reading && walkCell(reading);
    const power = num(cell?.rsrp_dbm);
    const fill = tile.status === 'unsampled' ? '#f5f7f3' : tile.status !== 'complete' ? '#a2aeaa' :
      power === null ? '#6072a1' : power < -110 ? '#c45b4a' : power < -95 ? '#c28d4e' : '#27856e';
    const x = 400 + (point.x-(minX+maxX)/2)*scale, y = 225 + (point.y-(minY+maxY)/2)*scale;
    const vertices = Array.from({length:6}, (_,i) => {
      const angle = (30+60*i)*Math.PI/180;
      return `${x + radius*scale*Math.cos(angle)},${y + radius*scale*Math.sin(angle)}`;
    });
    const marker = draw('polygon', {points:vertices.join(' '),fill,stroke:'#aab8b0','stroke-width':1,
      tabindex:tile.status === 'unsampled' ? -1 : 0, 'aria-label':`Tile ${tile.id}, ${tile.status.replace('_',' ')}`});
    if (tile.status === 'unsampled') continue;
    const show = () => { selectedWalkTile = tile.id; showHexDetails(route, tile, cell, reading, history.get(tile.id) || []); };
    marker.addEventListener('click',show);
    marker.addEventListener('keydown',event=>{ if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); show(); } });
    if (selectedWalkTile === tile.id) showHexDetails(route, tile, cell, reading, history.get(tile.id) || []);
  }
  draw('text',{x:752,y:36,fill:'#3c5c52'},'N ↑');
  $('walk-summary').textContent = `${route.survey_name || 'Survey'} · ${completeCount} complete · ${observed.length-completeCount} need revisit · ${radius} m radius · Outlined tiles are nearby unsampled areas.`;
}

function updateCampusScale(zoom, targetZoom) {
  $('campus-zoom-level').textContent = `${Number(zoom.toFixed(1))}×`;
  $('campus-zoom-out').disabled = targetZoom <= 1;
  $('campus-zoom-in').disabled = targetZoom >= campusNav.maxZoom;
  const rect = $('walk-map').getBoundingClientRect();
  const pixelsPerMeter = Math.min(rect.width / 800, rect.height / 600) * campusUnitsPerMeter * zoom;
  if (!pixelsPerMeter) return;
  const meters = [200, 100, 50, 25, 10, 5].find(distance => distance * pixelsPerMeter <= 120) || 5;
  const end = 2 + meters * pixelsPerMeter;
  $('campus-scale-line').setAttribute('d', `M2 1V6H${end}V1`);
  $('campus-scale-label').textContent = `${meters} m`;
}

function renderCampus(route, draw, locations, readings, history) {
  const atlas = window.GUC_CAMPUS;
  const [west,south,east,north] = atlas.bounds;
  const scale = Math.min(720/(east-west), 510/(north-south));
  campusUnitsPerMeter = scale;
  const project = (x,y) => [400+(x-(west+east)/2)*scale,300+((south+north)/2-y)*scale];
  const path = (points, closed) => points.map(([x,y],index)=>`${index===0?'M':'L'}${project(x,y).map(value=>value.toFixed(2)).join(' ')}`).join('')+(closed?'Z':'');
  const border = path(atlas.boundary,true);
  draw('rect',{width:800,height:600,fill:'#e8eeea'});
  const defs = draw('defs',{});
  const clip = draw('clipPath',{id:'guc-campus-clip'},null,defs);
  draw('path',{d:border},null,clip);
  const surface = draw('g',{'clip-path':'url(#guc-campus-clip)'});
  draw('path',{d:border,fill:'#f0f0e4'},null,surface);

  const shapes = new Map(), labels = [];
  for (const [kind,points,name] of atlas.features) {
    const closed = kind !== 'road' && kind !== 'path';
    if (!shapes.has(kind)) shapes.set(kind,[]);
    shapes.get(kind).push(path(points,closed));
    if (name && name.length <= 23) {
      const middle = points.slice(0,-1).reduce(([x,y],pair)=>[x+pair[0],y+pair[1]],[0,0]);
      labels.push([name,...project(middle[0]/(points.length-1),middle[1]/(points.length-1))]);
    }
  }
  const palette = {
    green:{fill:'#cadac1'}, parking:{fill:'#dcdcd5',stroke:'#c4c6bc','stroke-width':0.6},
    sport:{fill:'#bfd5c5',stroke:'#92b2a1','stroke-width':0.7},
    road:{fill:'none',stroke:'#fffef9','stroke-width':3.6,'stroke-linecap':'round','stroke-linejoin':'round'},
    path:{fill:'none',stroke:'#fcfbf7','stroke-width':1.2,'stroke-linecap':'round'},
    building:{fill:'#bcc5bc',stroke:'#91a29a','stroke-width':0.65},
  };
  for (const kind of ['parking','green','sport','road','path','building']) {
    if (shapes.has(kind)) draw('path',{d:shapes.get(kind).join(''),...palette[kind]},null,surface);
  }

  const rendered = new Map();
  const surveyTiles = draw('g',{'aria-label':'Campus hex tiles'},null,surface);
  let completeCount = 0, revisitCount = 0, pinnedMarker = null;
  const restoreDetails = () => {
    $('tile-network').innerHTML = '';
    if (rendered.has(selectedWalkTile)) { rendered.get(selectedWalkTile).details(true); return; }
    $('walk-detail').textContent = 'Hover over a hex to preview its details. Click or tap to keep it selected.';
    $('retake-tile').hidden = true;
    $('tile-history').hidden = true;
  };
  for (const [q,r] of atlas.tiles) {
    const id = `${q}:${r}`;
    const tile = locations.get(id) || {id,q,r,status:'unsampled'};
    if (tile.status === 'complete') completeCount++;
    else if (tile.status !== 'unsampled') revisitCount++;
    const reading = readings.get(id), cell = reading && walkCell(reading);
    const power = num(cell?.rsrp_dbm);
    const fill = tile.status === 'unsampled' ? 'transparent' : tile.status !== 'complete' ? '#a2aeaa' :
      power === null ? '#6072a1' : power < -110 ? '#c45b4a' : power < -95 ? '#c28d4e' : '#27856e';
    const radius = atlas.radius;
    const eastM = Math.sqrt(3)*radius*(q+r/2), northM = 1.5*radius*r;
    const center = project(eastM,northM);
    const vertices = Array.from({length:6},(_,i)=>{
      const angle=(30+60*i)*Math.PI/180;
      return [center[0]+radius*scale*Math.cos(angle),center[1]+radius*scale*Math.sin(angle)].map(n=>n.toFixed(2)).join(',');
    }).join(' ');
    const marker = draw('polygon',{points:vertices,fill,'fill-opacity':0.69,class:'campus-hex',
      'data-selected':String(selectedWalkTile===id),
      tabindex:tile.status==='unsampled' && id!==selectedWalkTile ? -1 : 0,role:'button',
      'aria-label':`Tile ${id}, ${tile.status.replace('_',' ')}`},null,surveyTiles);
    const coords = [30+northM/111195,31+eastM/(111195*Math.cos(Math.PI/6))];
    const details = pinned => showHexDetails(route,tile,cell,reading,history.get(id)||[],pinned,coords);
    rendered.set(id,{details});
    if (selectedWalkTile===id) pinnedMarker=marker;
    const choose = () => {
      if (pinnedMarker) pinnedMarker.setAttribute('data-selected','false');
      selectedWalkTile=id;
      pinnedMarker=marker;
      marker.setAttribute('data-selected','true');
      details(true);
    };
    marker.addEventListener('pointerenter',event=>{if(event.pointerType!=='touch' && !campusNav.dragging)details(false);});
    marker.addEventListener('pointerleave',event=>{if(event.pointerType!=='touch')restoreDetails();});
    marker.addEventListener('click',choose);
    marker.addEventListener('focus',()=>details(false));
    marker.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();choose();}});
  }

  for (const change of servingChanges(route)) {
    const gps = change.point.gps;
    const [x,y] = project((gps.longitude-31)*111195*Math.cos(Math.PI/6), (gps.latitude-30)*111195);
    changePin(draw,change,x,y,surface);
  }
  const names = draw('g',{class:'campus-labels','aria-hidden':'true'},null,surface);
  for (const [name,x,y] of labels) draw('text',{x,y,'text-anchor':'middle'},name,names);
  draw('path',{d:border,class:'campus-boundary'});
  campusNav.enable(true);
  restoreDetails();
  const outside = [...locations.keys()].filter(id=>!rendered.has(id)).length;
  $('walk-summary').textContent = `${route?.survey_name || 'New Cairo campus'} · ${completeCount} complete · ${revisitCount} need revisit · ${atlas.tiles.length-completeCount-revisitCount} unsampled · ${atlas.radius} m radius${outside ? ` · ${outside} saved outside the mapped boundary` : ''}`;
}

function showHexDetails(route, tile, cell, reading, events, pinned = true, center = null) {
  const labels = {retake_requested:'Retake requested',complete:'Complete',needs_revisit:'Needs revisit',unsampled:'No readings yet'};
  const state = labels[tile.status] || tile.status;
  const code = cell && networkCodes(cell,'android-telephony')[0];
  $('tile-network').innerHTML = code && cell.fresh && cell.technology === 'LTE' ? networkCard(code,num(cell.rsrp_dbm),'dBm','Serving LTE cell') : '';
  const parts = [`Tile ${tile.id}`, state];
  if (center) parts.push(`Center ${center.map(value=>value.toFixed(5)).join(', ')}`);
  if (cell) {
    parts.push(cell.technology, plmn(cell,'android-telephony'));
    if (num(cell.rsrp_dbm) !== null) parts.push(`RSRP ${cell.rsrp_dbm} dBm`);
    else if (num(cell.rssi_dbm) !== null) parts.push(`RSSI ${cell.rssi_dbm} dBm`);
    if (num(cell.pci) !== null) parts.push(`PCI ${cell.pci}`);
    if (num(cell.cell_identity) !== null) parts.push(`Cell ID ${cell.cell_identity}`);
    if (reading?.timestamp_utc) parts.push(reading.timestamp_utc);
    if (num(reading?.gps?.accuracy_m) !== null) parts.push(`GPS accuracy ±${Math.round(reading.gps.accuracy_m)} m`);
  }
  $('walk-detail').textContent = parts.join(' · ');
  $('retake-tile').hidden = !pinned || tile.status !== 'complete' || !route;
  const recordingThisSurvey = !!activeWalk && activeWalk.survey_key === route?.survey_key;
  $('retake-tile').disabled = !!radio.running && !recordingThisSurvey;
  $('retake-tile').onclick = route ? () => Native.requestRetake(recordingThisSurvey ? activeWalk.sample_id : route.sample_id, tile.id) : null;
  $('tile-history').hidden = !events.length;
  if (events.length) {
    const labels = {baseline_established:'Baseline saved',visible_cells_changed:'Visible cells changed',
      retake_requested:'Retake requested',retake_completed:'Retake saved'};
    const historyItems = [...events].sort((a,b)=>Date.parse(b.utc)-Date.parse(a.utc)).map(event => {
      const added = list(event.added), missing = list(event.not_seen);
      return `<li><strong>${esc(labels[event.kind] || event.kind)}</strong><time>${esc(event.utc)}</time>` +
        (added.length ? `<span>Newly seen · ${esc(added.join(', '))}</span>` : '') +
        (missing.length ? `<span>Not seen in two checks · ${esc(missing.join(', '))}</span>` : '') + '</li>';
    });
    $('tile-history').innerHTML = `<h4>Change history</h4><ol>${historyItems.join('')}</ol>`;
    $('tile-history').hidden = false;
  }
}

function renderWalk() {
  const route = walkRoutes().find(item => item.sample_id === $('walk-route').value);
  $('tile-network').innerHTML = '';
  $('change-legend').hidden = !servingChanges(route).length;
  const observations = routePoints(route).filter(p => p.power !== null);
  const stops = observations.map(p => ({s:{source:'android-telephony',location:{id:route.phone_observations[p.index].tile_id || [p.gps.latitude,p.gps.longitude].join(',')}},c:p.cell,power:p.power}));
  $('route-operators').hidden = !stops.length;
  $('walk-networks').innerHTML = coverageSummary(stops);
  const hex = route?.grid_id === 'cairo-hex-15-v1' && route.hex_radius_m === 15;
  const campus = !!window.GUC_CAMPUS && (!route || hex);
  $('legacy-walk-legend').hidden = hex || campus;
  $('hex-walk-legend').hidden = !hex && !campus;
  for (const id of ['campus-tools','campus-credit','campus-scale','campus-compass','campus-gestures']) $(id).hidden = !campus;
  if (!campus) campusNav.enable(false);
  $('retake-tile').hidden = true;
  $('tile-history').hidden = true;
  $('export-walk').disabled = !route || !!radio.running;
  const svg = $('walk-map');
  svg.replaceChildren();
  const draw = (tag, attributes, label, parent = svg) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    if (label) node.textContent = label;
    parent.append(node);
    return node;
  };
  if (campus) { renderHexWalk(route, draw); return; }
  svg.setAttribute('viewBox','0 0 800 450');
  for (let x = 0; x <= 800; x += 50) draw('line', {x1:x, x2:x, y1:0, y2:450, stroke:'#e6ece3'});
  for (let y = 0; y <= 450; y += 50) draw('line', {x1:0, x2:800, y1:y, y2:y, stroke:'#e6ece3'});
  if (hex) { renderHexWalk(route, draw); return; }
  const points = routePoints(route);
  if (!points.length) {
    const empty = route ? 'Waiting for a usable GPS fix' : 'Start a walk or import a survey';
    draw('text', {x:400,y:230,'text-anchor':'middle',fill:'#607468'}, empty);
    $('walk-summary').textContent = route ? `${list(route.phone_observations).length} readings saved so far. No usable GPS coordinates.` : 'Routes appear here after a campus walk is recorded or imported.';
    $('walk-detail').textContent = 'Select a dot to inspect its GPS and cell readings.';
    return;
  }
  const referenceLatitude = points[0].gps.latitude * Math.PI / 180;
  for (const point of points) {
    point.x = (point.gps.longitude - points[0].gps.longitude) * 111195 * Math.cos(referenceLatitude);
    point.y = (points[0].gps.latitude - point.gps.latitude) * 111195;
  }
  const minX = Math.min(...points.map(p=>p.x)), maxX = Math.max(...points.map(p=>p.x));
  const minY = Math.min(...points.map(p=>p.y)), maxY = Math.max(...points.map(p=>p.y));
  const scale = Math.min(690 / Math.max(20,maxX-minX), 340 / Math.max(20,maxY-minY));
  const screenX = p => 400 + (p.x-(minX+maxX)/2)*scale;
  const screenY = p => 225 + (p.y-(minY+maxY)/2)*scale;
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1], b = points[i];
    if (b.index !== a.index+1 || b.time-a.time > 10000) continue;
    draw('line',{x1:screenX(a),y1:screenY(a),x2:screenX(b),y2:screenY(b),stroke:'#718c83','stroke-width':2});
  }
  for (const point of points) {
    const color = point.power === null ? '#a2aeaa' : point.power < -110 ? '#c45b4a' : point.power < -95 ? '#c28d4e' : '#27856e';
    const marker = draw('circle',{cx:screenX(point),cy:screenY(point),r:6,fill:color,class:'map-point',tabindex:0,
      'aria-label': point.power === null ? 'Route point, no fresh LTE RSRP' : `Route point, RSRP ${point.power} dBm`});
    function choose() {
      $('tile-more').open = true;
      const cell = point.cell;
      const cellLabel = cell ? `${cell.technology} · ${plmn(cell,'android-telephony')} · PCI ${cell.pci ?? '—'}` : 'No registered cell';
      $('walk-detail').textContent = `${point.gps.latitude.toFixed(5)}, ${point.gps.longitude.toFixed(5)} · GPS accuracy ±${Math.round(point.gps.accuracy_m)} m · ${cellLabel} · ${point.power === null ? 'No fresh LTE RSRP for this point' : `${point.power} dBm`}`;
    }
    marker.addEventListener('click',choose);
    marker.addEventListener('keydown',event=>{ if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); choose(); } });
  }
  draw('text',{x:752,y:36,fill:'#3c5c52'},'N ↑');
  const meters = scale < 1.5 ? 50 : 10;
  draw('line',{x1:25,y1:418,x2:25+meters*scale,y2:418,stroke:'#3c5c52','stroke-width':3});
  draw('text',{x:25,y:410,fill:'#3c5c52'},`${meters} m`);
  for (const change of servingChanges(route)) {
    const point = points.find(p => p.index === change.point.index);
    changePin(draw,change,screenX(point),screenY(point));
  }
  const colored = points.filter(point=>point.power !== null);
  const weak = colored.filter(point=>point.power < -110).length;
  const medianPower = median(colored.map(point=>point.power));
  $('walk-summary').textContent = `${points.length} mapped readings out of ${list(route.phone_observations).length} · ${colored.length} with fresh LTE RSRP · ${weak} weak${medianPower === null ? '' : ` · Median ${fmt(medianPower)} dBm`}${route.capture_status === 'partial' ? ' · Partial walk' : ''}`;
}
function renderMap(rs){
  const frame=$('map-layer').value,groups=new Map();
  const latitudes=rs.map(r=>num(r.s.location?.latitude)).filter(v=>v!==null);
  const referenceLatitude=latitudes.length?latitudes.reduce((a,b)=>a+b,0)/latitudes.length:0;
  for(const r of rs){const l=r.s.location;if(!l)continue;let x,y;
    if(frame==='gps'){if(num(l.longitude)===null||num(l.latitude)===null)continue;x=l.longitude*Math.cos(referenceLatitude*Math.PI/180);y=-l.latitude;}
    else{if(frame!==`indoor:${l.building||''}|${l.floor||''}`||num(l.map_x)===null||num(l.map_y)===null)continue;x=l.map_x;y=-l.map_y;}
    if(!groups.has(l.id))groups.set(l.id,{l,x,y,rs:[]});groups.get(l.id).rs.push(r);
  }
  const points=Array.from(groups.values()), svg=$('map');svg.replaceChildren();
  const el=(tag,attrs,text)=>{const node=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [k,v]of Object.entries(attrs))node.setAttribute(k,v);if(text!==undefined)node.textContent=text;return node;};
  for(let x=0;x<=800;x+=50)svg.append(el('line',{x1:x,y1:0,x2:x,y2:450,stroke:'#e6ece3'}));
  for(let y=0;y<=450;y+=50)svg.append(el('line',{x1:0,y1:y,x2:800,y2:y,stroke:'#e6ece3'}));
  if(!points.length){svg.append(el('text',{x:400,y:220,'text-anchor':'middle',fill:'#6d7c74','font-size':16},'No points with coordinates in this layer'));$('map-note').textContent='Add GPS coordinates or consistent X/Y coordinates for a building and floor. No online map is used.';return;}
  let minX=Math.min(...points.map(p=>p.x)),maxX=Math.max(...points.map(p=>p.x)),minY=Math.min(...points.map(p=>p.y)),maxY=Math.max(...points.map(p=>p.y));
  const dx=Math.max(maxX-minX,frame==='gps'?.0001:1),dy=Math.max(maxY-minY,frame==='gps'?.0001:1),scale=Math.min(680/dx,330/dy);
  for(const p of points){const x=400+(p.x-(minX+maxX)/2)*scale,y=225+(p.y-(minY+maxY)/2)*scale,power=median(p.rs.map(r=>r.power));
    const color=power===null?'#a2aeaa':power<Number($('threshold').value)?'#c45b4a':power<-95?'#c28d4e':'#27856e';
    const circle=el('circle',{cx:x,cy:y,r:13,fill:color,tabindex:0,class:'map-point','aria-label':`${p.l.name}: ${fmt(power)} dBm`});
    const choose=()=>{selected=p.l.id;pointDetails(p);};circle.addEventListener('click',choose);circle.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}});svg.append(circle);
    svg.append(el('text',{x:x+19,y:y+4,fill:'#283b33','font-size':13},p.l.id));
    if(selected===p.l.id)pointDetails(p);
  }
  $('map-note').textContent=`${points.length} mapped points. Colors use the median available dBm at each point; no coverage is inferred between points. Floor/building details remain in each sample.`;
}
function pointDetails(p){$('point-name').textContent=p.l.name;const samples=new Map(p.rs.map(r=>[r.s.sample_id,r.s]));const power=median(p.rs.map(r=>r.power));
  $('point-info').innerHTML=`<dl><dt>Fixed point</dt><dd>${esc(p.l.id)}</dd><dt>Building / floor</dt><dd>${esc(p.l.building||'—')} / ${esc(p.l.floor||'—')}</dd><dt>Captures in current filter</dt><dd>${samples.size}</dd><dt>Median comparable RSRP</dt><dd>${power===null?'Unavailable / uncalibrated':fmt(power)+' dBm'}</dd><dt>PLMN observations</dt><dd>${esc([...new Set(p.rs.map(r=>r.op))].join(', '))}</dd><dt>Physical cell IDs</dt><dd>${esc([...new Set(p.rs.map(r=>r.c.pci).filter(x=>num(x)!==null))].join(', ')||'—')}</dd><dt>Decode status</dt><dd>${esc([...new Set(p.rs.map(r=>r.s.decoding_status))].join(', '))}</dd></dl>`;
}
function renderCompleteness(samples){const groups=new Map();for(const s of samples){const key=`${s.location.id}|${s.source}|${s.technology}|${s.receiver?.center_frequency_hz||'modem'}`;if(!groups.has(key))groups.set(key,[]);groups.get(key).push(s);}
  $('completeness').innerHTML=table(['Point / source','Carrier','Complete','Fresh independent tablet captures','Status'],Array.from(groups.values()).map(g=>{const n=g.filter(complete).length,fresh=g.filter(s=>complete(s)&&s.independent_repeat_evidence).length,android=g[0].source==='android-telephony',ok=android?fresh>=3:n>=3;return `<tr><td>${esc(g[0].location.id)} · ${esc(g[0].source)}${g[0].synthetic?' <span class="badge demo">Synthetic</span>':''}</td><td>${esc(g[0].technology)} ${g[0].receiver?.center_frequency_hz?fmt(g[0].receiver.center_frequency_hz/1e6,3)+' MHz':''}</td><td>${n}</td><td>${android?fresh:'—'}</td><td><span class="badge ${ok?'':'warn'}">${ok?'≥ 3 repeats':'Needs more captures'}</span></td></tr>`;}));
}
function renderSamples(rs){const query=$('search').value.toLowerCase();const filtered=rs.filter(r=>JSON.stringify([r.s.location,r.c.pci,r.op,r.s.decoding_status,r.s.sample_id]).toLowerCase().includes(query));
  $('samples-table').innerHTML=table(['Point / sample','Time (UTC)','Source / repeat','Carrier / PCI','PLMN evidence','RSRP','RSRQ','Status'],filtered.map(r=>`<tr class="selectable" data-sample="${esc(r.s.sample_id)}"><td>${esc(r.s.location.id)} · ${esc(r.s.location.name)}${r.s.synthetic?' <span class="badge demo">Synthetic</span>':''}${isDeviceTest(r.s)?' <span class="badge">Off-campus test</span>':''}</td><td>${esc(r.s.capture_start_utc||r.s.created_utc)}</td><td>${esc(r.s.source)} / ${esc(r.s.repeat_index)}</td><td>${r.frequency?fmt(r.frequency/1e6,3)+' MHz':'—'} / ${esc(r.c.pci)}</td><td>${esc(r.op)}</td><td>${num(r.c.rsrp_dbm)!==null?fmt(r.c.rsrp_dbm)+' dBm':num(r.c.rsrp_relative_db)!==null?fmt(r.c.rsrp_relative_db)+' relative dB':'—'}${r.s.source==='android-telephony'&&!r.c.fresh?' (stale/unavailable)':''}</td><td>${fmt(r.c.rsrq_db)} dB</td><td>${esc(r.s.decoding_status)}${r.s.capture_status==='partial'?' / partial':''}</td></tr>`));
  document.querySelectorAll('[data-sample]').forEach(node=>node.addEventListener('click',()=>{$('sample-detail').textContent=JSON.stringify(list(survey.samples).find(s=>s.sample_id===node.dataset.sample),null,2);}));
}
function renderValidation(){
  const real=campusSamples().filter(s=>!s.synthetic&&complete(s)),sdr=rows(real.filter(s=>s.source==='pluto')).filter(r=>num(r.c.pci)!==null),phone=rows(real.filter(s=>s.source==='android-telephony')).filter(r=>r.c.registered&&r.c.fresh),windowSeconds=Number($('match-window').value),comparisons=[];
  for(const a of sdr){const candidates=phone.filter(b=>a.s.location.id===b.s.location.id&&Math.abs(time(a.s)-time(b.s))<=windowSeconds*1000).sort((b,c)=>Math.abs(time(a.s)-time(b.s))-Math.abs(time(a.s)-time(c.s)));if(!candidates.length)continue;const b=candidates[0],samePCI=a.c.pci===b.c.pci,sameFrequency=a.frequency!==null&&b.frequency!==null&&Math.abs(a.frequency-b.frequency)<110000;const sdrPlmns=list(a.c.sib1?.plmns).map(p=>p.mcc+'-'+p.mnc),modemPlmn=b.c.mcc&&b.c.mnc?b.c.mcc+'-'+b.c.mnc:null,samePLMN=sdrPlmns.length&&modemPlmn?sdrPlmns.includes(modemPlmn):null,sameCI=num(a.c.sib1?.cell_identity)!==null&&num(b.c.cell_identity)!==null?a.c.sib1.cell_identity===b.c.cell_identity:null;
    let verdict=!samePCI||!sameFrequency?'Different / frequency unavailable':samePLMN===false||sameCI===false?'Identity differs':samePLMN===true&&sameCI===true?'Cell identity agrees':'PCI + frequency agree; identity incomplete';
    comparisons.push(`<tr><td>${esc(a.s.location.id)}</td><td>${Math.round(Math.abs(time(a.s)-time(b.s))/1000)} s</td><td>${esc(a.c.pci)} / ${esc(b.c.pci)}</td><td>${fmt(a.frequency/1e6,3)} / ${b.frequency?fmt(b.frequency/1e6,3):'—'} MHz</td><td>${esc(verdict)}</td><td>${a.power!==null&&b.power!==null?fmt(a.power-b.power)+' dB':'Uncalibrated / unavailable'}</td><td>${esc(b.s.phone_operating_state)}</td></tr>`);
  }
  $('validation-table').innerHTML=table(['Point','Time gap','PCI SDR / phone','Frequency SDR / phone','Identity comparison','RSRP SDR − phone','Phone state'],comparisons);
  const observations=real.filter(s=>s.source==='android-telephony').flatMap(s=>list(s.phone_observations).flatMap(o=>list(o.cells).filter(c=>c.registered&&c.fresh&&c.technology==='LTE').map(c=>({s,o,c})))).sort((a,b)=>Date.parse(a.o.timestamp_utc)-Date.parse(b.o.timestamp_utc));
  const changes=[];let previous=null;const seen=new Set();for(const x of observations){const stamp=x.c.cell_timestamp_ns+':'+x.s.receiver?.device;if(seen.has(stamp))continue;seen.add(stamp);const key=`${x.c.mcc}-${x.c.mnc}:${x.c.cell_identity}:${x.c.earfcn}:${x.c.pci}`;if(previous&&key!==previous.key)changes.push(`<tr><td>${esc(x.o.timestamp_utc)}</td><td>${esc(x.s.location.id)}</td><td>${esc(previous.key)}</td><td>${esc(key)}</td><td>${esc(x.s.phone_operating_state)}</td><td>Serving identity changed; handover/reselection not established.</td></tr>`);previous={key};}
  $('changes').innerHTML=table(['UTC','Point','Previous identity','New identity','Operating state','Interpretation'],changes);
}
function load(data){if(!data||!Array.isArray(data.samples)||data.samples.some(s=>s.schema!=='guc-observatory/1'||!s.location?.id||!s.sample_id))throw new Error('Expected a guc-observatory/1 survey bundle with valid samples.');survey=data;reloadOptions();render();}
window.nativeSurvey=data=>{try{if(list(data.samples).some(sample=>sample.sample_id===activeWalk?.sample_id))activeWalk=null;load(data);}catch(e){status('Invalid saved data: '+e.message);}};
window.nativeStatus=status;
window.nativeRadio=data=>{radio=data;$('platform').textContent=`${data.device||'Android'} · ${data.android||''}`;$('device-state').textContent=`Location permission: ${data.precise_location_permission?'precise':'missing'} · Phone state: ${data.phone_permission?'granted':'missing'} · Location: ${data.location_enabled?'on':'off'} · Airplane: ${data.airplane_mode?'on':'off'}. Normal modem signaling can occur.`;$('start').disabled=!!data.running;$('device-test').disabled=!!data.running;$('stop').disabled=!data.running||data.walking;$('walk-start').disabled=!!data.running;$('walk-stop').disabled=!data.walking;$('walk-permissions').disabled=!!data.running;$('export').disabled=!!data.running;$('export-zip').disabled=!!data.running;$('export-walk').disabled=!!data.running||!$('walk-route').value;$('demo').disabled=!!data.running;$('refresh').disabled=!!data.running;};
window.nativeWalkStart = route => { activeWalk = route; refreshWalkRoutes(route.sample_id); };
window.nativeWalkTile = event => {
  if (!activeWalk) return;
  activeWalk.walk_tiles[event.tile.id] = event.tile;
  if (event.observation) activeWalk.phone_observations.push(event.observation);
  if (event.change) (activeWalk.tile_history ||= []).push(event.change);
  renderWalk();
};
window.nativeReading = observation => {
  const cells = list(observation.cells);
  const cell = cells.find(c => c.connection_status === 1) || cells.find(c => c.registered) || cells[0];
  if (!cell) {
    $('live-reading').textContent = observation.error || 'Android has no LTE or GSM readings available right now.';
    return;
  }
  const parts = [cell.technology, cell.registered ? 'registered cell' : 'observed cell', plmn(cell, 'android-telephony')];
  if (num(cell.pci) !== null) parts.push(`PCI ${cell.pci}`);
  if (num(cell.earfcn) !== null) parts.push(`EARFCN ${cell.earfcn}`);
  if (num(cell.arfcn) !== null) parts.push(`ARFCN ${cell.arfcn}`);
  if (num(cell.rsrp_dbm) !== null) parts.push(`RSRP ${cell.rsrp_dbm} dBm`);
  if (num(cell.rsrq_db) !== null) parts.push(`RSRQ ${cell.rsrq_db} dB`);
  if (num(cell.rssi_dbm) !== null) parts.push(`RSSI ${cell.rssi_dbm} dBm`);
  parts.push(cell.fresh ? 'Fresh reading' : 'Older cached reading');
  $('live-reading').textContent = parts.join(' · ');
};
window.nativeGps=data=>{const f=$('record-form');f.elements.latitude.value=data.latitude;f.elements.longitude.value=data.longitude;status(`Cached GNSS position: ${Math.round(data.age_s)} seconds old, accuracy ±${Math.round(data.accuracy_m)} m. Verify it matches this point.`);};
for (const button of document.querySelectorAll('[data-view]')) {
  button.addEventListener('click', () => {
    for (const view of document.querySelectorAll('.view')) view.hidden = view.id !== `view-${button.dataset.view}`;
    for (const item of document.querySelectorAll('.nav')) {
      item.classList.toggle('active', item === button);
      item.setAttribute('aria-current', item === button ? 'page' : 'false');
    }
    document.body.classList.toggle('testing', button.dataset.view === 'live');
    if (button.dataset.view !== 'live') window.stopLiveRepeat?.();
    $('page-title').textContent = button.dataset.view === 'overview' ? 'Coverage overview' : button.textContent;
  });
}
for(const id of ['source','operator','map-layer','threshold','show-demo','match-window'])$(id).addEventListener('change',render);
$('search').addEventListener('input',()=>renderSamples(sampleRows()));
$('import').onclick=()=>native?Native.importSurvey():$('file').click();
$('file').onchange=async event=>{try{const file=event.target.files[0];if(!file)return;if(file.size>20*1024*1024)throw new Error('JSON exceeds 20 MB.');const data=JSON.parse(await file.text());load(Array.isArray(data.samples)?data:{schema:data.schema,samples:[data]});status(`Loaded ${survey.samples.length} samples locally.`);}catch(e){status('Import failed: '+e.message);}event.target.value='';};
$('export').onclick=()=>{if(native){Native.exportSurvey(false);return;}const blob=new Blob([JSON.stringify(survey,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='guc-survey.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('export-zip').onclick=()=>Native.exportSurvey(true);
$('permissions').onclick=()=>Native.permissions();$('refresh').onclick=()=>Native.refresh();$('stop').onclick=()=>Native.stopRecording();$('gps').onclick=()=>Native.gps();
$('device-test').onclick=()=>{ $('live-reading').textContent='Waiting for the first cell reading.'; Native.startDeviceTest(); };
$('walk-permissions').onclick = () => Native.permissions();
$('walk-stop').onclick = () => Native.stopWalk();
$('export-walk').onclick = () => Native.exportWalk($('walk-route').value);
$('campus-zoom-in').onclick = () => campusNav.zoomBy(1.4);
$('campus-zoom-out').onclick = () => campusNav.zoomBy(1/1.4);
$('campus-zoom-reset').onclick = () => campusNav.reset();
$('walk-route').onchange = () => {
  selectedWalkTile = null;
  campusNav.reset(true);
  $('walk-detail').textContent = 'Select a tile or point for its recorded details.';
  renderWalk();
};
$('walk-form').onsubmit = event => {
  event.preventDefault();
  if (!native) return;
  const fields = new FormData($('walk-form'));
  Native.startWalk(JSON.stringify({name: fields.get('name'), survey: fields.get('survey'), public_area: fields.get('public_area') === 'on'}));
};
$('existing').onchange=()=>{const point=campusSamples().find(s=>s.location?.id===$('existing').value)?.location;const form=$('record-form');for(const key of ['id','name','building','floor','route','latitude','longitude','map_x','map_y'])form.elements[key].value=point?.[key]??'';};
$('record-form').onsubmit=event=>{event.preventDefault();if(!native){status('Use the Android APK for live modem measurements.');return;}try{const form=$('record-form'),data=Object.fromEntries(new FormData(form)),location={};for(const k of ['id','name','building','floor','route'])location[k]=data[k].trim();for(const [k,min,max]of [['latitude',-90,90],['longitude',-180,180],['map_x',-100000,100000],['map_y',-100000,100000]]){location[k]=data[k]===''?null:Number(data[k]);if(location[k]!==null&&(!Number.isFinite(location[k])||location[k]<min||location[k]>max))throw new Error('Invalid '+k);}if((location.latitude===null)!==(location.longitude===null)||(location.map_x===null)!==(location.map_y===null))throw new Error('Supply both coordinates in each pair.');Native.startRecording(JSON.stringify({location,public_area:data.public_area==='on',duration_s:Number(data.duration_s),repeats:Number(data.repeats),notes:data.notes,operating_state:data.operating_state}));}catch(e){status(e.message);}};
$('demo').onclick=()=>{const samples=[];const labels=['North entrance','Library approach','Courtyard','Ground floor corridor'];for(let p=0;p<4;p++)for(let r=1;r<=3;r++)samples.push({schema:'guc-observatory/1',sample_id:`SYNTHETIC_${p}_${r}`,source:'synthetic',synthetic:true,technology:'LTE',location:{id:'DEMO'+(p+1),name:labels[p]+' (synthetic)',building:'Demonstration',floor:'0',latitude:30+p*.0003,longitude:31.4+(p%2)*.0006,map_x:p*20,map_y:(p%2)*20},repeat_index:r,created_utc:'2026-01-01T10:00:00Z',capture_status:'complete',decoding_status:'synthetic_visualization_only',receiver:{center_frequency_hz:1840e6},lte_cells:[{pci:100+p,rsrp_dbm:-85-p*11-r,rsrq_db:-8-p,sib1:{crc_passed:false,plmns:[]}}]});load({schema:'guc-observatory/1',samples});$('show-demo').checked=true;render();status('SYNTHETIC DISPLAY ONLY. No live cells or RF measurements. Native stored recordings are unchanged; tap Refresh device to restore them.');};
reloadOptions();render();
if(native)$('platform').textContent='Android reference logger';
