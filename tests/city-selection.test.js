import test from 'node:test';
import assert from 'node:assert/strict';
import { pickCity } from '../src/city-drawing.js';
import { station } from '../src/station.js';

const building = {
  lng: 116.46, lat: 39.91, height: 53, radius: 21,
  row: [116460000, 39910000, 53, 0, '', 21, -90, -90, 90, -90, 90, 90, -90, 90],
};

test('mounting a roof keeps the selected sample even when its footprint centre differs', () => {
  const point = { lat: 39.910075, lng: 116.46006 };
  const params = { kind: 'roof', surface: 55.2, clearance: 2.3 };
  const roof = station({ point, building }, params);
  assert.deepEqual(roof.point, point);
  assert.equal(roof.mount.eye, 57.5);
  assert.deepEqual(roof.mount.center, { lat: building.lat, lng: building.lng });
  assert.equal(roof.mount.surface, 55.2);
  assert.equal(roof.mount.clearance, 2.3);
  assert.deepEqual(station({ building }, params).point, { lat: building.lat, lng: building.lng });
});

test('a saved bridge mount keeps the selected deck and camera heights separate', () => {
  const point = { lat: 39.908, lng: 116.45 };
  const street = { id: 224, bridge: true, footbridge: true };
  const { mount } = station({ street, point }, { kind: 'footbridge', surface: 8.4, clearance: 1.7 });
  assert.equal(mount.streetId, street.id);
  assert.equal(mount.surface, 8.4);
  assert.equal(mount.clearance, 1.7);
  assert.equal(mount.eye, 10.1);
});

test('roof taps use the hit at roof elevation while facade taps still pick the building', () => {
  const ring = [[-8, -10], [8, -10], [8, 10], [-8, 10]];
  const section = { bottom: ring, top: ring, y0: 0, y1: building.height };
  const block = { x: 0, z: 0, building, sections: [section] };
  const lens = {
    scale: 1, boost: 2, ground: () => 3,
    project: (x, z, height) => [x, -z - height],
    flatPoint: (x, y, height) => ({ lng: building.lng + x / 1e5, lat: building.lat - (y + height) / 1e5 }),
  };
  const scene = { lens, blocks: [{ block, x: 0, y: -3, lift: 106 }], roads: [] };
  const roof = pickCity(scene, 6, -114);
  assert.deepEqual(roof.point, lens.flatPoint(6, -114, 109));
  assert.deepEqual(pickCity(scene, 0, -52).point, { lat: building.lat, lng: building.lng });
});
