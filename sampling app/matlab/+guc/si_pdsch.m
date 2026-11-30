function [pdsch,tbs] = si_pdsch(enb,dci)
% TS 36.213 SI-RNTI special cases, restricted to common DCI 1A/1C.
pdsch = [];
tbs = [];
if ~ismember(dci.DCIFormat,{'Format1A','Format1C'}), return; end
prbs = lteDCIResourceAllocation(enb,dci);
if isempty(prbs), return; end
if strcmp(dci.DCIFormat,'Format1A')
    if dci.ModCoding > 26, return; end
    tbs = double(lteTBS(2+mod(dci.TPCPUCCH,2),dci.ModCoding));
    rv = dci.RV;
else
    sizes = [40 56 72 120 136 144 176 208 224 256 280 296 328 336 392 488 ...
        552 600 632 696 776 840 904 1000 1064 1128 1224 1288 1384 1480 1608 1736];
    tbs = sizes(dci.ModCoding+1);
    rv = mod(ceil(1.5*mod(floor(enb.NFrame/2),4)),4);
end
scheme = 'Port0';
if enb.CellRefP > 1, scheme = 'TxDiversity'; end
pdsch = struct('RNTI',65535,'PRBSet',double(prbs),'NLayers',enb.CellRefP, ...
    'TxScheme',scheme,'Modulation',{{'QPSK'}},'RV',rv,'CSI','On','NTurboDecIts',8);
end
