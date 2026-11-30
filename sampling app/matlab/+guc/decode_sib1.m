function [sib,cfiLog] = decode_sib1(enb,grid,est)
% Search only common-space SI-RNTI; no UE identifiers or traffic decoding.
sib = struct('crc_passed',false,'raw_bits','','plmns',{{}},'status','no_crc_verified_sib1');
cfiLog = struct('frame',{},'subframe',{},'cfi',{});
L = size(lteDLResourceGrid(enb),2);
initialFrame = enb.NFrame;
states = containers.Map('KeyType','char','ValueType','any');
pdcch = struct('RNTI',65535,'SearchSpace','Common', ...
    'ControlChannelType','PDCCH','EnableCarrierIndication','Off', ...
    'EnableMultipleCSIRequest','Off','EnableSRSRequest','Off','NTxAnts',1);
for s = 0:floor(size(grid,2)/L)-1
    enb.NSubframe = mod(s,10);
    enb.NFrame = mod(initialFrame+floor(s/10),1024);
    if strcmp(enb.DuplexMode,'TDD') && ~ismember(enb.NSubframe,[0 5]), continue; end
    sf = grid(:,s*L+(1:L),:);
    [h,n] = lteDLChannelEstimate(enb,est,sf);
    [rx,hx] = lteExtractResources(ltePCFICHIndices(enb),sf,h);
    enb.CFI = lteCFIDecode(ltePCFICHDecode(enb,rx,hx,n));
    cfiLog(end+1) = struct('frame',enb.NFrame,'subframe',enb.NSubframe,'cfi',enb.CFI); %#ok<AGROW>
    if enb.NSubframe ~= 5 || mod(enb.NFrame,2) ~= 0, continue; end
    configs = 0;
    if strcmp(enb.DuplexMode,'TDD'), configs = 0:6; end
    for config = configs
        if strcmp(enb.DuplexMode,'TDD'), enb.TDDConfig = config; end
        [rx,hx] = lteExtractResources(ltePDCCHIndices(enb),sf,h);
        llr = ltePDCCHDecode(enb,rx,hx,n);
        messages = ltePDCCHSearch(enb,pdcch,llr);
        for k = 1:numel(messages)
            dci = messages{k};
            [pdsch,tbs] = guc.si_pdsch(enb,dci);
            if isempty(pdsch), continue; end
            [rx,hx] = lteExtractResources(ltePDSCHIndices(enb,pdsch,pdsch.PRBSet),sf,h);
            soft = ltePDSCHDecode(enb,pdsch,rx,hx,n);
            key = sprintf('%d_%d_%d',floor(enb.NFrame/8),config,tbs);
            previous = [];
            if isKey(states,key), previous = states(key); end
            [bits,crc,next] = lteDLSCHDecode(enb,pdsch,tbs,soft,previous);
            states(key) = next;
            if all(crc == 0)
                if iscell(bits), bits = bits{1}; end
                sib.crc_passed = true;
                sib.raw_bits = char(double(bits(:).')+'0');
                sib.status = 'recovered_crc_verified';
                sib.frame = enb.NFrame;
                sib.tdd_config_candidate = config;
                return;
            end
        end
    end
end
end
