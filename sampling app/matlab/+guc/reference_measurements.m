function [rsrpDB,rsrqDB] = reference_measurements(enb,grid)
% One receive antenna, CRS port 0; no dBm claim without receiver calibration.
L = size(lteDLResourceGrid(enb),2);
powers = [];
ratios = [];
for s = 0:floor(size(grid,2)/L)-1
    enb.NSubframe = mod(s,10);
    % Use subframes known to be downlink even before TDD config is known.
    if strcmp(enb.DuplexMode,'TDD') && ~ismember(enb.NSubframe,[0 5]), continue; end
    sf = grid(:,s*L+(1:L),1);
    indices = lteCellRSIndices(enb,0);
    rp = mean(abs(sf(indices)).^2);
    if strcmp(enb.CyclicPrefix,'Normal'), pilotSymbols = [1 5 8 12];
    else, pilotSymbols = [1 4 7 10]; end
    rssi = mean(sum(abs(sf(:,pilotSymbols)).^2,1));
    if rp > 0 && rssi > 0
        powers(end+1) = rp; %#ok<AGROW>
        ratios(end+1) = enb.NDLRB*rp/rssi; %#ok<AGROW>
    end
end
assert(~isempty(powers),'No reference measurements available.');
rsrpDB = 10*log10(mean(powers));
rsrqDB = 10*log10(mean(ratios));
end
