'use strict';

// In-memory demonstration of the tablet interface. This bridge never uses device APIs.
(() => {
  const at = new Date();
  const stamp = seconds => new Date(at.getTime() + seconds * 1000).toISOString();
  const demoCenter = [1668,-61];
  const exampleTile = demoCenter.join(':');
  const fixtures = [
    {q:0,r:0,status:'complete',power:-90,pci:82}, {q:1,r:0,status:'complete',power:-105,pci:84},
    {q:2,r:0,status:'complete',power:-115,pci:151,mnc:'02'}, {q:2,r:1,status:'needs_revisit'},
    {q:3,r:0,status:'complete',power:-94,pci:151,mnc:'02'}, {q:1,r:1,status:'complete',power:-89,pci:82,mnc:'03'},
    {q:0,r:1,status:'needs_revisit'}, {q:1,r:2,status:'complete',power:-99,pci:128,mnc:'04'},
  ].map(tile=>({...tile,q:tile.q+demoCenter[0],r:tile.r+demoCenter[1]}));
  function reading(tile, time) {
    const id = `${tile.q}:${tile.r}`;
    const ticks = (Date.parse(time) - at.getTime() + 180000) * 1e6;
    return {tile_id:id, timestamp_utc:time, gps_status:'located',
      gps:{latitude:30+22.5*tile.r/111195,longitude:31+Math.sqrt(3)*15*(tile.q+tile.r/2)/(111195*Math.cos(Math.PI/6)),accuracy_m:4,elapsed_realtime_ns:ticks},
      cells:[{technology:'LTE',registered:true,connection_status:1,mcc:'602',mnc:tile.mnc || '01',pci:tile.pci || 82,
        earfcn:1300,cell_identity:812503+(tile.pci || 82),cell_timestamp_ns:ticks,rsrp_dbm:tile.power ?? -92,rsrq_db:-10,fresh:true}]};
  }
  function route() {
    const tiles = {};
    for (const item of fixtures) {
      const id = `${item.q}:${item.r}`;
      tiles[id] = {id,q:item.q,r:item.r,status:item.status,updated_utc:stamp(-20)};
    }
    return {schema:'guc-observatory/1',sample_id:'DEMO-ROUTE',source:'android-telephony',synthetic:true,
      survey_scope:'campus_walk', survey_key:'demo',survey_name:'Synthetic campus demo',
      grid_id:'cairo-hex-15-v1',hex_radius_m:15,location:{id:'DEMO',name:'Example campus walk'},capture_status:'complete',
      capture_start_utc:stamp(-120),walk_tiles:tiles,
      phone_observations:fixtures.filter(tile=>tile.status==='complete').map((tile,i)=>reading(tile,stamp(-40+i*4))),
      tile_history:[{tile_id:exampleTile,utc:stamp(-15),kind:'visible_cells_changed',
        added:['LTE 602-01 ECI 812503'],not_seen:['LTE 602-01 ECI 835391']}]};
  }
  let sample = route(), timer = null;
  let running = false;
  const showRadio = () => window.nativeRadio({device:'Tablet demo',android:'simulated',precise_location_permission:true,
    phone_permission:true,location_enabled:true,airplane_mode:false,running,walking:running});
  const showSample = () => window.nativeSurvey({schema:'guc-observatory/1',samples:[sample]});
  function stop() { clearInterval(timer); timer = null; running = false; showSample(); showRadio(); }
  function tell(message) { window.nativeStatus(`Demo · ${message}`); }
  function download() {
    const file = new Blob([JSON.stringify(sample,null,2)],{type:'application/json'});
    const url = URL.createObjectURL(file), link = document.createElement('a');
    link.href = url;
    link.download = 'synthetic-walk-demo.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url),1000);
  }
  function changeTile(tile, state) {
    const time = new Date().toISOString();
    const updated = {...tile,status:state,updated_utc:time};
    sample.walk_tiles[tile.id] = updated;
    const event = {utc:time, tile_id:tile.id, kind:state === 'complete' ? 'retake_completed' : 'retake_requested'};
    sample.tile_history.push(event);
    if (state === 'complete') {
      const fixture = fixtures.find(item => item.q === tile.q && item.r === tile.r);
      sample.phone_observations.push(reading(fixture || tile,time));
    }
    showSample();
  }
  window.Native = {
    refresh() { stop(); sample = route(); showSample(); tell('Reset to the example walk. Select the first green tile to inspect its history.'); },
    requestRetake(walkId,tileId) {
      const tile = sample.walk_tiles[tileId];
      if (walkId !== sample.sample_id || tile?.status !== 'complete') return;
      changeTile(tile,'retake_requested');
      tell(`Tile ${tileId} is gray. Use Start walk to simulate collecting it again.`);
    },
    startWalk() {
      if (running) return;
      running = true;
      showRadio();
      tell('Simulating movement and fresh measurements.');
      timer = setInterval(() => {
        const pending = Object.values(sample.walk_tiles).find(tile=>tile.status==='retake_requested') ||
          Object.values(sample.walk_tiles).find(tile=>tile.status==='needs_revisit');
        if (pending) { changeTile(pending,'complete'); tell(`Simulated reading saved in tile ${pending.id}.`); }
        else { stop(); tell('All example tiles have readings.'); }
      },1800);
    },
    stopWalk() { stop(); tell('Walk paused.'); },
    startDeviceTest() {
      window.nativeReading(reading(fixtures[0],stamp(0)));
      tell('Example LTE reading shown.');
    },
    stopRecording() { stop(); },
    permissions() { tell('No Android permissions are needed for this laptop preview.'); },
    gps() { tell('GPS is simulated in this preview.'); },
    importSurvey() { tell('Import is available in the laptop dashboard and installed Android app.'); },
    exportSurvey() { download(); },
    exportWalk() { download(); },
  };
  window.addEventListener('DOMContentLoaded',() => {
    showSample();
    showRadio();
    document.querySelector('[data-view="walk"]').click();
    document.querySelector('#walk-form input[name="name"]').value = 'Example campus walk';
    document.querySelector('#walk-form input[name="public_area"]').checked = true;
    document.querySelector(`[aria-label="Tile ${exampleTile}, complete"]`)?.dispatchEvent(new Event('click'));
    tell(`Example tile ${exampleTile} is selected. Review its history and try Retake tile.`);
  });
})();
