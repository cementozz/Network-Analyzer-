function capture_pluto(jobFile)
% Receive-only bounded hardware capture, saving portable interleaved float IQ.
job = jsondecode(fileread(jobFile));
record = jsondecode(fileread(job.record_file));
assert(strcmp(record.source,'pluto'), 'Only Pluto jobs are accepted.');
cfg = record.receiver;
n = record.raw.samples_requested;
assert(isfield(job,'authorization_file'), 'Record the applicable authorization before accessing hardware.');
auth = jsondecode(fileread(job.authorization_file));
campus = auth.public_campus_areas_only && record.location.public_area;
namedSite = ~auth.public_campus_areas_only && isfield(auth,'live_test_site') && ...
    isfield(record,'survey_scope') && strcmp(record.survey_scope,'device_test') && ...
    strcmp(auth.live_test_site,record.location.name) && ~isempty(auth.live_test_site);
assert(auth.approved && (campus || namedSite), 'The recording site must match the authorization.');
assert(~isempty(auth.approved_by) && strlength(string(auth.reference)) >= 5, 'Missing authorization reference or approver.');
assert(datetime(auth.valid_until,'InputFormat','yyyy-MM-dd','TimeZone','Africa/Cairo') + days(1) > ...
    datetime('now','TimeZone','Africa/Cairo'), 'Recorded authorization has expired.');
bands = auth.downlink_bands_hz;
assert(size(bands,2) == 2 && any(bands(:,1) <= cfg.center_frequency_hz-cfg.sample_rate_hz/2 & ...
    bands(:,2) >= cfg.center_frequency_hz+cfg.sample_rate_hz/2), 'Sampled spectrum is outside the recorded approved downlink ranges.');
assert(n >= 1 && n <= 16777216, 'Oversized capture is disabled.');
assert(exist('sdrrx','file') ~= 0, 'Install the Pluto Communications Toolbox support package.');
rx = sdrrx('Pluto', 'RadioID', cfg.radio_id, ...
    'CenterFrequency', cfg.center_frequency_hz, ...
    'BasebandSampleRate', cfg.sample_rate_hz, ...
    'GainSource', 'Manual', 'Gain', cfg.gain_db, 'OutputDataType', 'single');
cleanup = onCleanup(@() release(rx));
response = struct('capture_start_utc',utcstamp());
try
    [iq, hardware] = capture(rx, n, 'Samples');
    response.capture_end_utc = utcstamp();
    assert(numel(iq) == n, 'Receiver returned an incomplete sample buffer.');
    assert(isfield(hardware,'DataContiguity') && hardware.DataContiguity == 1, ...
        'Capture continuity was not confirmed. Do not analyze this recording.');
    response.raw = struct('continuous',true);
    response.receiver = struct('hardware_metadata',hardware, ...
        'sample_rate_hz',hardware.BasebandSampleRate,'center_frequency_hz',hardware.CenterFrequency);
    fid = fopen(job.raw_file, 'w', 'ieee-le');
    assert(fid ~= -1, 'Cannot create raw IQ file.');
    fileCleanup = onCleanup(@() fclose(fid));
    written = fwrite(fid, [real(iq(:)).'; imag(iq(:)).'], 'single');
    assert(written == 2*n, 'Could not write the complete recording.');
    clear fileCleanup;
    response.capture_status = 'complete';
catch exception
    response.capture_status = 'failed';
    response.error = exception.message;
    savejson(job.response_file, response);
    rethrow(exception);
end
savejson(job.response_file, response);
end

function output = utcstamp()
output = char(datetime('now','TimeZone','UTC','Format',"yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"));
end

function savejson(path, value)
fid = fopen(path,'w','n','UTF-8');
assert(fid ~= -1, 'Cannot save metadata.');
cleanup = onCleanup(@() fclose(fid));
fprintf(fid,'%s',jsonencode(value,PrettyPrint=true));
end
