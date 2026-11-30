'use strict';

function snapshotNetworks(cells, source) {
  const groups = new Map();
  for (const cell of cells) {
    if (source === 'android-telephony' && (!cell.fresh || cell.technology !== 'LTE')) continue;
    for (const code of networkCodes(cell, source)) {
      if (!groups.has(code)) groups.set(code, []);
      groups.get(code).push(cell);
    }
  }
  const absolute = [...groups.values()].flat().some(c => num(c.rsrp_dbm) !== null);
  const unit = absolute ? 'dBm' : 'relative dB';
  const field = absolute ? 'rsrp_dbm' : 'rsrp_relative_db';
  const entries = [...groups].map(([code, group]) => {
    const sorted = group.sort((a,b) => (num(b[field]) ?? -Infinity) - (num(a[field]) ?? -Infinity));
    return {code, cell:sorted[0], value:num(sorted[0][field])};
  }).sort((a,b) => (b.value ?? -Infinity) - (a.value ?? -Infinity) || a.code.localeCompare(b.code));
  return entries.map(({code,cell,value}) => networkCard(code, value, unit, [
    code, num(cell.pci) === null ? '' : 'PCI ' + cell.pci,
    num(cell.rsrq_db) === null ? '' : 'RSRQ ' + fmt(cell.rsrq_db) + ' dB'
  ].filter(Boolean).join(' · '))).join('');
}

function showSnapshot(record) {
  const cells = list(record.lte_cells), gsm = record.technology === 'GSM';
  const confirmed = cells.some(c => networkCodes(c,'pluto').length);
  const details = [];
  let headline;
  if (record.decoding_error) headline = 'I/Q saved · decoder unavailable or failed';
  else if (gsm) headline = record.gsm?.status === 'fcch_consistent' ? 'GSM timing detected' : 'No confirmed GSM timing';
  else headline = confirmed ? 'LTE network identified' : cells.length ? 'LTE cell found · operator unconfirmed' : 'No verified LTE cell';
  $('live-outcome').textContent = headline;
  const receiver = record.receiver;
  $('live-time').textContent = fmt(receiver.center_frequency_hz / 1e6, 3) + ' MHz · ' + record.capture_end_utc + ' · Pluto RX';
  $('live-networks').innerHTML = snapshotNetworks(cells, 'pluto');
  if (!confirmed && cells.length) {
    const first = cells[0];
    $('live-networks').textContent = 'PCI ' + first.pci + (num(first.rsrq_db) !== null ? ' · RSRQ ' + fmt(first.rsrq_db) + ' dB' : '');
  }
  if (record.decoding_error) details.push('LTE requires MATLAB LTE Toolbox and Signal Processing Toolbox. ' + record.decoding_error);
  for (const c of cells) {
    const bandwidth = {6:1.4,15:3,25:5,50:10,75:15,100:20}[c.mib?.NDLRB];
    details.push(['PCI ' + c.pci, c.mib_crc_passed ? 'MIB verified' : 'MIB unconfirmed',
      bandwidth ? bandwidth + ' MHz' : '', num(c.mib?.NFrame) !== null ? 'SFN ' + c.mib.NFrame : '',
      c.sib1?.crc_passed ? 'SIB1 CRC passed' : 'SIB1 unconfirmed',
      num(c.rsrp_relative_db) !== null ? 'RSRP ' + fmt(c.rsrp_relative_db) + ' relative dB' : ''].filter(Boolean).join(' · '));
  }
  for (const carrier of list(record.gsm?.carriers)) {
    details.push(fmt(carrier.carrier_frequency_hz / 1e6, 3) + ' MHz · ' + list(carrier.bursts).length + ' FCCH candidate bursts · ' + list(carrier.matching_intervals_s).length + ' timing matches');
  }
  if (num(record.raw?.mean_power_dbfs) !== null) details.push('Received sample power ' + fmt(record.raw.mean_power_dbfs) + ' dBFS');
  details.push('Recording: sampling app/live-tests/' + record.sample_id);
  $('live-details').textContent = details.join('\n');
  $('live-evidence').hidden = false;
  $('live-evidence').open = !!record.decoding_error;
}

let keepReading = false;
window.stopLiveRepeat = () => {keepReading = false;};
document.addEventListener('visibilitychange', () => {if (document.hidden) keepReading = false;});
$('sdr-stop').onclick = () => {keepReading = false; $('sdr-stop').disabled = true;};
$('sdr-tech').onchange = () => {$('sdr-bandwidth').hidden = $('sdr-tech').value !== 'LTE';};
$('sdr-form').onsubmit = async event => {
  event.preventDefault();
  if ($('sdr-start').disabled || !window.PLUTO_LIVE) return;
  const params = {technology:$('sdr-tech').value, mhz:Number($('sdr-mhz').value),
    narrow:$('sdr-width').value === 'narrow', gain:Number($('sdr-gain').value),
    site:window.PLUTO_LIVE.site, confirmed:$('sdr-confirm').checked};
  const controls = [...$('sdr-form').querySelectorAll('input,select,button')].filter(el => el.id !== 'sdr-stop');
  controls.forEach(el => el.disabled = true);
  keepReading = $('sdr-repeat').checked;
  $('sdr-stop').hidden = !keepReading;
  $('sdr-stop').disabled = false;
  $('live-networks').replaceChildren();
  $('live-time').textContent = '';
  $('live-evidence').hidden = true;
  try {
    let count = 0;
    do {
      $('sdr-start').textContent = 'Reading Pluto…';
      if (!count) $('live-outcome').textContent = 'Capturing and decoding…';
      const response = await fetch('/api/read', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(params)});
      const record = await response.json();
      if (!response.ok) throw new Error(record.error || 'Receiver request failed.');
      showSnapshot(record);
      count++;
      if (record.decoding_error || count >= 10 || !keepReading) break;
      await new Promise(resolve => setTimeout(resolve, 1500));
    } while (keepReading);
  } catch (e) {
    $('live-outcome').textContent = 'Reading interrupted';
    $('live-time').textContent = e.message;
    $('live-networks').replaceChildren();
    $('live-evidence').hidden = true;
  } finally {
    keepReading = false;
    controls.forEach(el => el.disabled = false);
    $('sdr-stop').hidden = true;
    $('sdr-start').textContent = 'Capture & decode';
  }
};

if (window.PLUTO_LIVE) {
  $('sdr-form').hidden = false;
  $('live-offline').hidden = window.PLUTO_LIVE.has_clearance_file;
  if (!window.PLUTO_LIVE.has_clearance_file) $('live-offline').textContent = 'Receiver setup: add your site and approved downlink ranges to sampling app/authorization.json, then reload.';
  $('sdr-site').textContent = 'I am at the approved location (' + (window.PLUTO_LIVE.site || 'site missing from clearance file') + ').';
  $('platform').textContent = 'Laptop · Pluto receiver';
  if (window.location.hash === '#live') document.querySelector('[data-view="live"]').click();
} else if (native) {
  $('live-offline').hidden = true;
  $('live-title').textContent = 'Tablet modem';
  $('live-source').textContent = 'Android CellInfo';
  $('live-permissions').onclick = () => Native.permissions();
  const describeReading = window.nativeReading;
  window.nativeReading = observation => {
    describeReading(observation);
    const cells = list(observation.cells);
    $('live-networks').innerHTML = snapshotNetworks(cells,'android-telephony');
    $('live-outcome').textContent = cells.some(c => c.fresh) ? 'Fresh modem reading' : cells.length ? 'Cached modem reading' : 'No cell reading';
    $('live-time').textContent = observation.timestamp_utc || '';
  };
  $('device-test').onclick = () => {
    $('live-networks').replaceChildren();
    $('live-outcome').textContent = 'Waiting for the modem';
    $('live-time').textContent = '';
    $('live-reading').textContent = '';
    Native.startDeviceTest();
  };
}
