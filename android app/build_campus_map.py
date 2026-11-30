"""Convert a downloaded OSM XML extract into the offline campus map asset."""
import json
import math
import sys
from collections import Counter
from pathlib import Path
import xml.etree.ElementTree as ET


SOURCE = 'https://www.openstreetmap.org/way/1006213155'
OUTPUT = Path(__file__).resolve().parent / 'app/src/main/assets/campus-data.js'
RADIUS = 15
SCALE = 111195


def xy(lat, lon):
    return [round((float(lon) - 31) * SCALE * math.cos(math.radians(30)), 2),
            round((float(lat) - 30) * SCALE, 2)]


def inside(point, ring):
    x, y = point
    within = False
    for (ax, ay), (bx, by) in zip(ring, ring[1:]):
        if (ay > y) != (by > y) and x < ax + (bx - ax) * (y - ay) / (by - ay):
            within = not within
    return within


def tags(element):
    return {tag.get('k'): tag.get('v') for tag in element.findall('tag')}


def kind(attributes, closed):
    if closed and 'building' in attributes:
        return 'building'
    if closed and attributes.get('leisure') in ('pitch', 'sports_centre', 'track'):
        return 'sport'
    if closed and attributes.get('amenity') == 'parking':
        return 'parking'
    if closed and (attributes.get('leisure') in ('garden', 'park') or attributes.get('landuse') in ('grass', 'flowerbed', 'forest')):
        return 'green'
    if 'highway' in attributes:
        return 'path' if attributes['highway'] in ('footway', 'path', 'steps', 'pedestrian', 'corridor') else 'road'
    return None


def campus_tiles(ring, bounds):
    xmin, ymin, xmax, ymax = bounds
    size = math.sqrt(3) * RADIUS
    result = []
    for r in range(math.floor(ymin / (1.5 * RADIUS)) - 1, math.ceil(ymax / (1.5 * RADIUS)) + 2):
        center_y = 1.5 * RADIUS * r
        for q in range(math.floor(xmin / size - r / 2) - 1, math.ceil(xmax / size - r / 2) + 2):
            center_x = size * (q + r / 2)
            samples = [(center_x, center_y)]
            samples += [(center_x + math.cos(math.radians(a)) * RADIUS,
                         center_y + math.sin(math.radians(a)) * RADIUS) for a in range(30, 390, 60)]
            if any(inside(point, ring) for point in samples):
                result.append([q, r])
    return result


def build(source):
    root = ET.parse(source).getroot()
    nodes = {node.get('id'): xy(node.get('lat'), node.get('lon')) for node in root.findall('node')}
    ways = root.findall('way')

    def geometry(way):
        refs = [node.get('ref') for node in way.findall('nd')]
        return [nodes[ref] for ref in refs] if all(ref in nodes for ref in refs) else []

    boundary_way = next(way for way in ways if way.get('id') == '1006213155')
    boundary = geometry(boundary_way)
    if len(boundary) < 4 or boundary[0] != boundary[-1]:
        raise ValueError('The source does not contain a complete GUC campus boundary.')
    east, north = zip(*boundary)
    bounds = [min(east), min(north), max(east), max(north)]
    features = []
    for way in ways:
        points = geometry(way)
        if len(points) < 2:
            continue
        properties = tags(way)
        feature_kind = kind(properties, points[0] == points[-1])
        if not feature_kind or not any(inside(point, boundary) for point in points):
            continue
        label = ''
        if feature_kind == 'building':
            label = properties.get('name:en') or properties.get('ref') or properties.get('name') or ''
        features.append([feature_kind, points, label])
    tiles = campus_tiles(boundary, bounds)
    data = {'source': SOURCE, 'attribution': '© OpenStreetMap contributors', 'license': 'ODbL-1.0',
            'version': boundary_way.get('version'), 'radius': RADIUS, 'bounds': bounds,
            'boundary': boundary, 'features': features, 'tiles': tiles}
    return data


if __name__ == '__main__':
    campus = build(sys.argv[1])
    OUTPUT.write_text('// OpenStreetMap contributors · ODbL-1.0 · https://www.openstreetmap.org/copyright\n'
                      'window.GUC_CAMPUS = ' + json.dumps(campus, ensure_ascii=True, separators=(',', ':')) + ';\n', encoding='utf-8')
    print(f"{len(campus['tiles'])} hexes; {dict(Counter(f[0] for f in campus['features']))}")
