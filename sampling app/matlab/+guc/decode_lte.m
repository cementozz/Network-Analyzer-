function cells = decode_lte(iq, sampleRate, calibration)
% Detect candidate cells, require BCH CRC, decode only SI-RNTI broadcasts.
% Algorithm/API references are in SOURCES.md. No C-RNTI search is performed.
base = struct('NDLRB',6,'NSubframe',0,'CellRefP',4);
targetRate = 1.92e6;
[p,q] = rat(targetRate / sampleRate,1e-10);
narrow = resample(double(iq),p,q);
est = struct('PilotAverage','UserDefined','FreqWindow',9,'TimeWindow',9, ...
    'InterpType','Cubic','InterpWindow','Centered','InterpWinSize',3);
cells = struct([]);
seen = [];
for mode = {'FDD','TDD'}
    for prefix = {'Normal','Extended'}
        enb = base;
        enb.DuplexMode = mode{1};
        enb.CyclicPrefix = prefix{1};
        if strcmp(enb.DuplexMode,'TDD')
            enb.TDDConfig = 0;
            enb.SSC = 0;
        end
        alg = struct('MaxCellCount',3,'SSSDetection','PostFFT');
        [ids,offsets,peaks] = lteCellSearch(enb,narrow,alg);
        for index = 1:numel(ids)
            if ismember(ids(index),seen), continue; end
            candidate = enb;
            candidate.NCellID = ids(index);
            try
                synchronized = narrow(offsets(index)+1:end,:);
                cfo = lteFrequencyOffset(candidate,synchronized);
                synchronized = lteFrequencyCorrect(candidate,synchronized,cfo);
                grid = lteOFDMDemodulate(candidate,synchronized);
                symbols = size(lteDLResourceGrid(candidate),2);
                decoded = false;
                for frame = 0:floor(size(grid,2)/(10*symbols))-1
                    sf = grid(:,frame*10*symbols+(1:symbols),:);
                    [h,noise] = lteDLChannelEstimate(candidate,est,sf);
                    indices = ltePBCHIndices(candidate);
                    [data,channel] = lteExtractResources(indices,sf,h);
                    [~,~,mod4,mib,ports] = ltePBCHDecode(candidate,data,channel,noise);
                    if ports > 0 && ~isempty(mib)
                        actual = lteMIB(mib,candidate);
                        actual.CellRefP = ports;
                        actual.NFrame = mod(actual.NFrame+mod4,1024);
                        decoded = actual.NDLRB > 0;
                        if decoded, break; end
                    end
                end
                if ~decoded, continue; end
                entry = struct('pci',double(ids(index)),'correlation_peak',double(peaks(index)), ...
                    'frequency_offset_hz',double(cfo),'mib',actual, ...
                    'mib_crc_passed',true,'rsrp_dbm',[],'rsrp_relative_db',[], ...
                    'rsrq_db',[],'measurement_note','No full-band measurement available.', ...
                    'sib1',struct('crc_passed',false,'raw_bits','','plmns',{{}},'status','not_decoded'), ...
                    'cfi_observations',struct([]),'pdcch_occupancy',[], ...
                    'load_note','PDCCH occupancy not measured. CFI alone is not cell load.');
                % SFN above belongs to the successful PBCH frame; use its time.
                startSeconds = (offsets(index) + frame*targetRate*.01) / targetRate;
                fullInfo = lteOFDMInfo(actual);
                if sampleRate < fullInfo.SamplingRate
                    entry.sib1.status = 'insufficient_captured_bandwidth';
                else
                    [a,b] = rat(fullInfo.SamplingRate/sampleRate,1e-10);
                    fullWave = resample(double(iq),a,b);
                    fullWave = lteFrequencyCorrect(actual,fullWave,cfo);
                    % Re-establish frame timing at the full rate and pick the PBCH frame.
                    first = round(startSeconds*fullInfo.SamplingRate);
                    first = max(0,min(first,size(fullWave,1)-1));
                    actual.NSubframe = 0;
                    fullGrid = lteOFDMDemodulate(actual,fullWave(first+1:end,:));
                    [rsrp,rsrq] = guc.reference_measurements(actual,fullGrid);
                    entry.rsrp_relative_db = rsrp;
                    entry.rsrq_db = rsrq;
                    entry.measurement_note = 'RSRP estimate in digital grid units; RSRQ from CRS-bearing symbols. Calibrate and validate against phone measurements.';
                    if ~isempty(calibration) && isfinite(calibration)
                        entry.rsrp_dbm = rsrp + calibration;
                        entry.measurement_note = 'RSRP uses the user-supplied calibration offset; its validity depends on matching receiver settings.';
                    end
                    [entry.sib1,entry.cfi_observations] = guc.decode_sib1(actual,fullGrid,est);
                end
                seen(end+1) = ids(index); %#ok<AGROW>
                if isempty(cells), cells = entry; else, cells(end+1) = entry; end %#ok<AGROW>
            catch exception
                fprintf('Candidate PCI %d failed: %s\n',ids(index),exception.message);
            end
        end
    end
end
end
