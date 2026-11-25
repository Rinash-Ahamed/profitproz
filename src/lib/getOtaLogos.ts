import fs from 'fs';
import path from 'path';
import optimizedAssets from './ota-logo-assets.json';

export type OtaLogo = { src: string; alt: string; width?: number; height?: number; srcSet?: string };

export function getOtaLogos(): OtaLogo[] {
  const otaDirectory = path.join(process.cwd(), 'public', 'ota');
  let filenames: string[] = [];

  try {
    filenames = fs.readdirSync(otaDirectory);
  } catch (error) {
    console.error('Error reading OTA logos directory:', error);
    return [];
  }

  const logos = filenames
    .filter(filename => /\.(png|jpe?g|webp|svg)$/i.test(filename))
    .map(filename => {
      const nameWithoutExt = path.parse(filename).name;
      let alt = nameWithoutExt;

      alt = alt.charAt(0).toUpperCase() + alt.slice(1);

      if (alt.toLowerCase() === 'mmt') alt = 'MakeMyTrip';
      if (alt.toLowerCase() === 'goibibo') alt = 'Goibibo';
      if (alt.toLowerCase() === 'yatra') alt = 'Yatra';
      if (alt.toLowerCase() === 'expedia') alt = 'Expedia';
      if (alt.toLowerCase() === 'agoda') alt = 'Agoda';
      if (alt.toLowerCase() === 'airbnb') alt = 'Airbnb';
      if (alt.toLowerCase() === 'booking.com') alt = 'Booking.com'; 

      const optimized = optimizedAssets[filename as keyof typeof optimizedAssets];
      return {
        ...optimized,
        src: optimized?.src || `/ota/${filename}`,
        alt: alt,
      };
    });

  logos.sort((a, b) => a.alt.localeCompare(b.alt));

  return logos;
}
