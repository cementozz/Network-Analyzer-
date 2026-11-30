"""Read LTE SIB1 root PLMN/TAC/cell identity from a CRC-verified BCCH UPER payload.

The extension tree is preserved as raw bits, not interpreted. This intentionally
does not parse dedicated signaling, paging, subscriber identities or user traffic.
"""


def parse_sib1(bits):
    if isinstance(bits, str):
        if any(c not in '01' for c in bits):
            raise ValueError('SIB1 must be a binary bit string.')
        bits = [int(c) for c in bits]
    else:
        bits = list(bits)
        if any(b not in (0, 1) for b in bits):
            raise ValueError('SIB1 contains non-binary values.')
    cursor = 0

    def read(count):
        nonlocal cursor
        if cursor + count > len(bits):
            raise ValueError('Truncated BCCH/SIB1 payload.')
        value = 0
        for bit in bits[cursor:cursor + count]:
            value = value * 2 + bit
        cursor += count
        return value

    def digits(count):
        values = [read(4) for _ in range(count)]
        if any(digit > 9 for digit in values):
            raise ValueError('Invalid PLMN BCD digit.')
        return ''.join(map(str, values))

    # BCCH-DL-SCH-Message.message=c1, c1=systemInformationBlockType1.
    if read(1) != 0 or read(1) != 1:
        raise ValueError('BCCH payload is not SystemInformationBlockType1.')
    read(3)  # p-Max, tdd-Config, nonCriticalExtension presence flags.
    csg_present = read(1)
    count = read(3) + 1
    if count > 6:
        raise ValueError('Invalid PLMN list length.')
    plmns = []
    inherited_mcc = None
    for _ in range(count):
        if read(1):
            inherited_mcc = digits(3)
        if inherited_mcc is None:
            raise ValueError('First PLMN omits its MCC.')
        mnc = digits(read(1) + 2)
        reserved = read(1) == 0
        plmns.append({'mcc': inherited_mcc, 'mnc': mnc, 'reserved_for_operator': reserved})
    tac = read(16)
    ci = read(28)
    barred = read(1) == 0
    intra = read(1) == 0
    csg_indication = bool(read(1))
    csg_identity = read(27) if csg_present else None
    return {'plmns': plmns, 'tracking_area_code': tac, 'cell_identity': ci,
            'cell_barred': barred, 'intra_frequency_reselection_allowed': intra,
            'csg_indication': csg_indication, 'csg_identity': csg_identity,
            'parsed_root_bits': cursor,
            'parser_scope': 'SIB1 cellAccessRelatedInfo root only; other fields remain in raw_bits'}
