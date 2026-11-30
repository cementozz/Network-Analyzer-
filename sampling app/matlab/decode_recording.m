function decode_recording(jobFile)
% Offline broadcast-only LTE analysis; no radio object is constructed here.
job = jsondecode(fileread(jobFile));
record = jsondecode(fileread(job.record_file));
assert(strcmp(record.technology,'LTE'), 'Use Python for GSM FCCH evidence.');
assert(~record.synthetic, 'Synthetic noise is not an LTE measurement.');
assert(exist('lteCellSearch','file') ~= 0, 'LTE Toolbox is required.');
fid = fopen(job.raw_file,'r','ieee-le');
assert(fid ~= -1, 'Cannot open raw recording.');
cleanup = onCleanup(@() fclose(fid));
v = fread(fid,[2 Inf],'single=>single');
iq = complex(v(1,:).',v(2,:).');
sampleRate = record.receiver.sample_rate_hz;
if isfield(record.receiver,'requested_sample_rate_hz') && abs(sampleRate-record.receiver.requested_sample_rate_hz) <= 100
    % Use the nominal rate for rational resampling when the hardware rounds by only a few hertz.
    sampleRate = record.receiver.requested_sample_rate_hz;
end
response = struct;
response.analysis_sample_rate_hz = sampleRate;
response.lte_cells = guc.decode_lte(iq, sampleRate, ...
    record.receiver.amplitude_to_dbm_offset);
response.analysis_utc = char(datetime('now','TimeZone','UTC','Format',"yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"));
if isempty(response.lte_cells)
    response.decoding_status = 'no_crc_verified_lte_cell';
elseif any(arrayfun(@(x) x.sib1.crc_passed, response.lte_cells))
    response.decoding_status = 'sib1_recovered';
else
    response.decoding_status = 'mib_recovered_sib1_unconfirmed';
end
out = fopen(job.response_file,'w','n','UTF-8');
assert(out ~= -1, 'Cannot save analysis.');
outputCleanup = onCleanup(@() fclose(out));
fprintf(out,'%s',jsonencode(response,PrettyPrint=true));
end
