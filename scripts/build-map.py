"""Generate small, self-hosted vector cells. Python 3.12 + osmium + shapely.
Usage: python scripts/build-map.py beijing-latest.osm.pbf
Source https://download.geofabrik.de/asia/china/beijing.html (OSM, ODbL).
"""
from collections import defaultdict
from pathlib import Path
import gzip
import json
import math
import sys
import osmium
from shapely import from_wkb
from shapely.geometry import box, LineString

osm = osmium.geom.WKBFactory()
zoom18 = 2**26
roads = dict(motorway='express', trunk='express', primary='primary', secondary='secondary',
             tertiary='tertiary', residential='local', unclassified='local', service='service',
             living_street='local', pedestrian='walk', footway='walk', path='walk', steps='walk',
             cycleway='walk', track='service')
greens = {'park','garden','golf_course','recreation_ground','nature_reserve','pitch','playground'}
culture = {'museum','attraction','theme_park','gallery','zoo','viewpoint'}

def project(lon,lat):
    return (round((lon+180)*zoom18/360),round((1-math.asinh(math.tan(math.radians(lat)))/math.pi)*zoom18/2))

def unproject(x,y):
    return x/zoom18*360-180,math.degrees(math.atan(math.sinh(math.pi*(1-2*y/zoom18))))

def emit(kind,name,geom,group,detail=1):
    global number
    if geom.is_empty: return
    if geom.geom_type.startswith('Multi') or geom.geom_type=='GeometryCollection':
        for part in geom.geoms: emit(kind,name,part,group,detail)
        return
    if geom.geom_type=='Polygon':
        paths=[geom.exterior,*geom.interiors]
    elif geom.geom_type in ('Point','LineString'):
        paths=[geom]
    else: return
    rings=[]
    for path in paths:
        vals=[]
        prev=None
        for lon,lat in path.coords:
            x,y=project(lon,lat)
            if detail>1: x,y=round(x/detail)*detail,round(y/detail)*detail
            if prev==(x,y): continue
            vals.extend([x-prev[0],y-prev[1]] if prev else [x,y])
            prev=(x,y)
        if len(vals)>=6 or (len(vals)>=4 and geom.geom_type=='LineString') or geom.geom_type=='Point':
            rings.append(vals)
    if not rings: return
    x1,y1,x2,y2=geom.bounds
    z=9 if group=='wide' else 12
    step=2**(26-z)
    l,t=project(x1,y2)
    r,b=project(x2,y1)
    r,b=max(l,r-1),max(t,b-1)
    if group=='city' and (r//step-l//step+1)*(b//step-t//step+1)>5 and sum(map(len,rings))>350:
        from shapely.ops import clip_by_rect
        for x in range(l//step,r//step+1):
            for y in range(t//step,b//step+1):
                part=clip_by_rect(geom,*unproject(x*step,(y+1)*step),*unproject((x+1)*step,y*step))
                emit(kind,name,part,group,detail)
        return
    number+=1
    row=[number,kind,name,*rings]
    for x in range(l//step,r//step+1):
        for y in range(t//step,b//step+1):
            data[group,x,y].append(row)

def put(kind, name, geom, large=False, extra=False):
    if not window.intersects(geom): return
    if large:
        emit(kind,name,geom.simplify(.00028,preserve_topology=False),'wide',16)
    if extra and not urban.intersects(geom): return
    if kind in ('local','service','walk') and not urban.intersects(geom):
        if kind!='local' or not name: return
    g=geom.simplify(.000012 if extra else .000041,preserve_topology=False)
    if not g.is_empty:
        emit(kind,name,g,'detail' if extra else 'city',1 if extra else 2)

def title(t):
    name=t.get('name:zh') or t.get('name') or ''
    return name.split(';')[0] if len(name)<25 else ''

def poi(t,name):
    if not name: return None
    if t.get('place') in ('city','town','suburb','neighbourhood','quarter','village'):
        return t['place']
    if t.get('railway')=='station':
        return 'metro' if t.get('station')=='subway' or t.get('subway')=='yes' else 'station'
    if t.get('tourism') in culture or t.get('historic') in ('monument','castle','city_gate','memorial','palace'):
        return 'sight'
    if t.get('amenity') in ('university','hospital') or t.get('shop')=='mall':
        return 'poi'
    return None

class Extract(osmium.SimpleHandler):
    def node(self,n):
        t=n.tags
        if 'name' not in t: return
        name=title(t)
        k=poi(t,name)
        if not k: return
        from shapely.geometry import Point
        p=Point(n.location.lon,n.location.lat)
        put(k,name,p,k in ('city','town','suburb','station'))

    def way(self,w):
        t=w.tags
        road=t.get('highway','')
        k=roads.get(road)
        if road.endswith('_link'): k='link'
        if t.get('railway')=='rail' and not t.get('tunnel'): k='rail'
        if t.get('waterway') in ('river','canal','stream','drain'): k='river'
        if not k or len(w.nodes)<2: return
        try: line=LineString([(n.lon,n.lat) for n in w.nodes])
        except osmium.InvalidLocationError: return
        name=title(t) if k not in ('walk','service','link','rail') else ''
        put(k,name,line,k in ('express','primary','secondary','rail','river'),k=='walk')

    def area(self,a):
        t=a.tags
        land,nat,leisure=t.get('landuse'),t.get('natural'),t.get('leisure')
        name=title(t)
        k=None
        if 'building' in t: k='building'
        elif nat=='water' or land in ('reservoir','basin') or t.get('waterway')=='riverbank': k='water'
        elif leisure in greens or land in ('grass','recreation_ground','village_green','cemetery') or nat in ('grassland','scrub'): k='park'
        elif land=='forest' or nat=='wood': k='wood'
        elif land in ('commercial','retail','industrial','residential','education') or t.get('amenity') in ('hospital','school','university'): k='block'
        if not k: return
        try: g=from_wkb(osm.create_multipolygon(a))
        except (RuntimeError,osmium.InvalidLocationError): return
        if not window.intersects(g): return
        if name and k not in ('park','water','wood'):
            label=poi(t,name)
            if label: put(label,name,g.representative_point(),label=='station')
            elif k=='building' and g.area>.00000015 and len(name)<15 and not name[0].isdigit():
                put('site',name,g.representative_point(),extra=True)
        if k in ('block','building') and not urban.intersects(g): return
        if k=='block': name=''
        if k=='building': name=''
        if k=='wood' and g.area>.001: g=g.simplify(.0002,preserve_topology=False)
        if k in ('park','wood','water') and g.area<.00000025: return
        put(k,name,g,k in ('park','wood','water') and g.area>.000015,k=='building')

def build(src, region=None):
    global window, urban, data, number
    window = box(*region.bounds) if region else box(115.35, 39.35, 117.6, 41.1)
    urban = box(*region.urban) if region else box(116.16, 39.74, 116.69, 40.10)
    out = (region.out if region else Path(__file__).resolve().parents[1] / 'public') / 'map'
    out.mkdir(parents=True, exist_ok=True)
    data = defaultdict(list)
    number = 0
    Extract().apply_file(src, locations=True, idx='flex_mem')
    sizes = defaultdict(int)
    index = []
    for (group, x, y), rows in data.items():
        raw = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).encode()
        content = gzip.compress(raw, compresslevel=8, mtime=0)
        name = f'{group}-{x}-{y}'
        (out / (name + '.bin')).write_bytes(content)
        index.append(name)
        sizes[group] += len(content)
    (out / 'index.json').write_text(json.dumps(index, separators=(',', ':')))
    print(len(index), 'cells, bytes:', dict(sizes))


if __name__ == '__main__':
    build(sys.argv[1])
