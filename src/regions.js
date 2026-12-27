import { landmarks } from './landmarks.js';

// Leaflet bounds of the half-open XYZ tile ranges used by the relief generator.
function reliefBounds([zoom, left, right, top, bottom]) {
  const scale = 2 ** zoom;
  const corner = (x, y) => [
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / scale))) * 180) / Math.PI,
    (x * 360) / scale - 180,
  ];
  return [corner(left, bottom), corner(right, top)];
}

// Bounds describe local map coverage, not administrative boundaries.
// Footprint centers in WGS84, © OpenStreetMap contributors, ODbL 1.0.
export const regions = [
  {
    id: 'beijing',
    name: '北京',
    bounds: [[39.35, 115.35], [41.1, 117.6]],
    terrainTiles: [[11, 1680, 1694, 766, 782], [12, 3368, 3376, 1549, 1555]],
    landmarks,
  },
  {
    id: 'shanghai',
    name: '上海',
    bounds: [[31.02, 121.09], [31.46, 121.77]],
    terrainTiles: [[11, 1712, 1718, 834, 839], [12, 3428, 3432, 1671, 1676]],
    landmarks: [
      {
        name: '上海中心大厦',
        aliases: ['上海中心', '陆家嘴', 'Shanghai Tower'],
        district: '浦东新区',
        lat: 31.235555,
        lng: 121.501271,
        source: 'https://www.openstreetmap.org/way/165792123',
      },
      {
        name: '东方明珠广播电视塔',
        aliases: ['东方明珠', '东方明珠电视塔', '上海电视塔', '东方明珠塔', 'Oriental Pearl Tower'],
        district: '浦东新区',
        lat: 31.241894,
        lng: 121.495262,
        source: 'https://www.openstreetmap.org/way/40778038',
      },
      {
        name: '上海环球金融中心',
        aliases: ['环球金融中心', '开瓶器', 'SWFC', 'Shanghai World Financial Center'],
        district: '浦东新区',
        lat: 31.236577,
        lng: 121.503041,
        source: 'https://www.openstreetmap.org/way/10691100',
      },
      {
        name: '金茂大厦',
        aliases: ['上海金茂大厦', '金茂', 'Jin Mao Tower'],
        district: '浦东新区',
        lat: 31.237251,
        lng: 121.501406,
        source: 'https://www.openstreetmap.org/way/376075961',
      },
      {
        name: '上海世茂广场',
        aliases: ['世茂广场', '上海世茂国际广场', 'Shimao International Plaza'],
        district: '黄浦区',
        lat: 31.236359,
        lng: 121.471236,
        source: 'https://www.openstreetmap.org/way/51317372',
      },
      {
        name: '外滩中心',
        aliases: ['上海外滩中心', '外滩中心大厦', 'Bund Center'],
        district: '黄浦区',
        lat: 31.234546,
        lng: 121.483086,
        source: 'https://www.openstreetmap.org/way/10726438',
      },
      {
        name: '和平饭店',
        aliases: ['上海和平饭店', '和平饭店北楼', '华懋饭店', 'Fairmont Peace Hotel'],
        district: '黄浦区',
        lat: 31.241108,
        lng: 121.484495,
        source: 'https://www.openstreetmap.org/relation/2376366',
      },
      {
        name: '震旦国际大楼',
        aliases: ['震旦大厦', '震旦国际大厦', 'Aurora Plaza'],
        district: '浦东新区',
        lat: 31.236536,
        lng: 121.495267,
        source: 'https://www.openstreetmap.org/way/164970992',
      },
    ],
  },
  {
    id: 'tianjin',
    name: '天津',
    bounds: [[38.9, 116.79], [39.34, 117.49]],
    terrainTiles: [[11, 1688, 1694, 779, 785], [12, 3379, 3384, 1561, 1566]],
    landmarks: [
      {
        name: '天津环球金融中心',
        aliases: ['津塔', '天津塔', '天津津塔', 'Tianjin World Financial Center'],
        district: '和平区',
        lat: 39.12869,
        lng: 117.196359,
        source: 'https://www.openstreetmap.org/way/188391509',
      },
      {
        name: '天津广播电视塔',
        aliases: ['天塔', '天津电视塔', '天塔湖', 'Tianjin Radio and Television Tower'],
        district: '河西区',
        lat: 39.091918,
        lng: 117.175338,
        source: 'https://www.openstreetmap.org/way/868658339',
      },
      {
        name: '津湾广场9号',
        aliases: ['津湾广场', '津湾广场9号楼', '津湾广场九号楼'],
        district: '和平区',
        lat: 39.129339,
        lng: 117.203618,
        source: 'https://www.openstreetmap.org/way/1228222066',
      },
      {
        name: '天津站',
        aliases: ['天津东站', '天津火车站', 'Tianjin Railway Station'],
        district: '河北区',
        lat: 39.135602,
        lng: 117.2035,
        source: 'https://www.openstreetmap.org/relation/23098184',
      },
      {
        name: '渤海银行总部大厦',
        aliases: ['渤海银行大厦', '渤海银行总部'],
        district: '河东区',
        lat: 39.127804,
        lng: 117.208981,
        source: 'https://www.openstreetmap.org/way/1230036770',
      },
      {
        name: '天津世纪都会',
        aliases: ['世纪都会', '天津世纪都会大厦'],
        district: '和平区',
        lat: 39.116475,
        lng: 117.192254,
        source: 'https://www.openstreetmap.org/way/365609918',
      },
      {
        name: '天津大剧院',
        aliases: ['天津文化中心大剧院', 'Tianjin Grand Theatre'],
        district: '河西区',
        lat: 39.086323,
        lng: 117.209712,
        source: 'https://www.openstreetmap.org/way/461373558',
      },
    ],
  },
].map((region) => ({
  ...region,
  base: region.id === 'beijing' ? '' : `/regions/${region.id}`,
  buildingLayers: ['buildings', 'structures', 'cmab', 'inferred-buildings'],
  vegetation: true,
  terrainBounds: region.terrainTiles.map(reliefBounds),
}));
