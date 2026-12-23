import { Container, Graphics, Text } from 'pixi.js';
import type { Airport, Point } from '@aeroflow/shared';

export function label(parent: Container, text: string, x: number, y: number, size: number, fill: number) {
  const node = new Text({
    text, resolution: 2,
    style: { fontFamily: 'Arial, sans-serif', fontWeight: 'bold', fontSize: size, fill },
  });
  node.anchor.set(0.5);
  node.position.set(x, y);
  return parent.addChild(node);
}

function runway(parent: Container, path: Point[], north: boolean) {
  const [a, b] = path;
  const strip = parent.addChild(new Container());
  strip.position.set(a.x, a.y);
  strip.rotation = Math.atan2(b.y - a.y, b.x - a.x);
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const g = strip.addChild(new Graphics());
  g.roundRect(-42, -70, length + 84, 140, 16).fill(0x162940)
    .rect(-20, -48, length + 40, 96).fill(0x35485f)
    .rect(-20, -39, length + 40, 78).fill(0x29394d).stroke({ width: 3, color: 0x94a9bf });
  for (let x = 172; x < length - 172; x += 74) g.rect(x, -2, 39, 4);
  for (const x of [0, length - 46]) {
    for (let y = -30; y < 31; y += 8) g.rect(x, y, 46, 4);
  }
  for (const x of [228, length - 300]) {
    for (const y of [-27, 16]) g.rect(x, y, 72, 11);
  }
  g.fill(0xd4e3ef);
  for (let x = 0; x <= length; x += 65) {
    for (const y of [-53, 53]) g.circle(x, y, 2.5);
  }
  g.fill(0x96deff);
  label(strip, north ? '09L' : '09R', 104, 0, 34, 0xe9f3ff);
  label(strip, north ? '27R' : '27L', length - 104, 0, 34, 0xe9f3ff);
}

// Keep the static ground plan in metres. Only the camera transform changes
// while navigating. The parallel strips and apron follow the demo layout.
export function airfield(airport: Airport) {
  const ground = new Container();
  const g = ground.addChild(new Graphics());
  const { landing, takeoff } = airport.routes[0];
  const left = landing[0].x;
  const right = landing[1].x;
  const top = landing[0].y;
  const bottom = takeoff[0].y;
  for (let x = left - 1600; x <= right + 1600; x += 100) {
    g.moveTo(x, top - 1600).lineTo(x, bottom + 1600);
  }
  for (let y = top - 1600; y <= bottom + 1600; y += 100) {
    g.moveTo(left - 1600, y).lineTo(right + 1600, y);
  }
  g.stroke({ pixelLine: true, color: 0x1b3043 });
  for (let x = left - 400; x <= right + 400; x += 400) {
    for (let y = top - 400; y <= bottom + 400; y += 400) {
      g.moveTo(x - 9, y).lineTo(x + 9, y).moveTo(x, y - 9).lineTo(x, y + 9);
    }
  }
  g.stroke({ pixelLine: true, color: 0x36536b });

  const xs = airport.stands.map(s => s.position.x);
  const apron = Math.min(...xs) - 100;
  const span = Math.max(...xs) + 100 - apron;
  const baseline = airport.stands[0].position.y;
  g.roundRect(apron - 20, baseline - 120, span + 40, 355, 22)
    .fill(0x203144).stroke({ width: 3, color: 0x41536a });
  for (const { position: { x, y }, id } of airport.stands) {
    g.roundRect(x - 88, y - 82, 176, 163, 9).fill(0x293e54).stroke({ width: 2, color: 0x4c637b })
      .moveTo(x - 66, y - 49).lineTo(x - 66, y + 48).lineTo(x + 66, y + 48).lineTo(x + 66, y - 49)
      .stroke({ color: 0x8296aa, pixelLine: true });
    g.rect(x - 36, y + 89, 72, 36).fill(0x112237);
    label(ground, id, x, y + 107, 26, 0xceddec);
    g.rect(x - 95, y + 140, 190, 68).fill(0x314964)
      .rect(x - 87, y + 147, 174, 4).fill(0x79aec7)
      .rect(x - 86, y + 159, 172, 40).fill(0x263e56);
    for (let i = -72; i < 80; i += 29) g.rect(x + i, y + 161, 3, 35);
    g.fill(0x3e5770);
  }
  const middle = apron + span / 2;
  g.roundRect(middle - 137, baseline + 142, 274, 64, 10).fill(0x14283c);
  label(ground, 'APRON  A', middle, baseline + 174, 30, 0x9eb7cd);

  const taxi = airport.routes[0].taxiIn;
  const mainY = taxi[1].y;
  const lanes = airport.routes.flatMap(r => [r.taxiIn, r.pushback, r.taxiOut]);
  for (const [width, color] of [[74, 0x405169], [68, 0x263a50], [3, 0xefbd60]]) {
    for (const path of lanes) {
      g.moveTo(path[0].x, path[0].y);
      for (const p of path.slice(1)) g.lineTo(p.x, p.y);
    }
    g.stroke({ width, color, join: 'round', cap: 'round' });
  }
  for (let x = left + 40; x < right; x += 80) {
    g.circle(x, mainY - 43, 3).circle(x, mainY + 43, 3);
  }
  g.fill(0x5298d4);
  for (const { position: { x, y } } of airport.stands) {
    g.moveTo(x - 24, y).lineTo(x + 24, y);
  }
  g.stroke({ width: 4, color: 0xf3c373 });
  for (const x of [left + 148, right - 148]) {
    g.roundRect(x - 38, mainY - 109, 76, 43, 6).fill(0x142337).stroke({ color: 0xe6bc61, width: 3 });
    label(ground, x < middle ? 'A1' : 'A2', x, mainY - 87, 30, 0xffce70);
  }
  runway(ground, landing, true);
  runway(ground, takeoff, false);
  return ground;
}
