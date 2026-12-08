import sharp from "sharp";
const svg = (pad) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<rect width="512" height="512" rx="${pad ? 0 : 112}" fill="#ea580c"/>
<g transform="translate(256 262) scale(${pad ? 0.72 : 0.9})">
<rect x="-170" y="-110" width="340" height="230" rx="44" fill="#fff"/>
<rect x="-70" y="-150" width="140" height="60" rx="18" fill="#fff"/>
<circle cx="0" cy="8" r="82" fill="#ea580c"/>
<circle cx="0" cy="8" r="50" fill="#fff"/>
<circle cx="118" cy="-62" r="16" fill="#ea580c"/>
</g></svg>`;
for (const [name, size, pad] of [["icon-192.png",192,false],["icon-512.png",512,false],["icon-maskable-512.png",512,true],["apple-touch-icon.png",180,true]]) {
  await sharp(Buffer.from(svg(pad))).resize(size,size).png().toFile(`public/${name}`);
}
await sharp(Buffer.from(svg(false))).resize(48,48).png().toFile("src/app/icon.png");
