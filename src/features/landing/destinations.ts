import type { GlobePin, LonLat } from './Globe'

/** Destinations that get a pin. */
export const DESTINATIONS: GlobePin[] = [
  ['lisbon', 'Lisbon', '🚋', -9.14, 38.72], ['porto', 'Porto', '🍷', -8.61, 41.15], ['barcelona', 'Barcelona', '🥘', 2.17, 41.39],
  ['paris', 'Paris', '🥐', 2.35, 48.86], ['london', 'London', '🎡', -0.13, 51.5], ['amsterdam', 'Amsterdam', '🚲', 4.9, 52.37],
  ['rome', 'Rome', '🍝', 12.5, 41.9], ['athens', 'Athens', '🏛️', 23.73, 37.98], ['santorini', 'Santorini', '🌅', 25.43, 36.39],
  ['reykjavik', 'Reykjavík', '🌋', -21.9, 64.15], ['marrakech', 'Marrakech', '🕌', -7.99, 31.63], ['cape-town', 'Cape Town', '🐧', 18.42, -33.92],
  ['nairobi', 'Nairobi', '🦒', 36.82, -1.29], ['dubai', 'Dubai', '🏙️', 55.27, 25.2], ['goa', 'Goa', '🏖️', 73.83, 15.49],
  ['bangkok', 'Bangkok', '🛺', 100.5, 13.75], ['bali', 'Bali', '🌴', 115.19, -8.41], ['tokyo', 'Tokyo', '🗼', 139.69, 35.69],
  ['seoul', 'Seoul', '🍜', 126.98, 37.57], ['sydney', 'Sydney', '🦘', 151.21, -33.87], ['queenstown', 'Queenstown', '🏔️', 168.66, -45.03],
  ['honolulu', 'Honolulu', '🌺', -157.86, 21.31], ['vancouver', 'Vancouver', '🌲', -123.12, 49.28], ['big-sur', 'Big Sur', '🚗', -121.8, 36.27],
  ['new-york', 'New York', '🗽', -74, 40.71], ['new-orleans', 'New Orleans', '🎷', -90.07, 29.95], ['mexico-city', 'Mexico City', '🌮', -99.13, 19.43],
  ['tulum', 'Tulum', '🐢', -87.46, 20.21], ['havana', 'Havana', '🚙', -82.37, 23.11], ['cartagena', 'Cartagena', '🦜', -75.51, 10.39],
  ['cusco', 'Cusco', '🦙', -71.97, -13.53], ['rio', 'Rio', '🎉', -43.17, -22.91], ['buenos-aires', 'Buenos Aires', '💃', -58.38, -34.6],
  ['banff', 'Banff', '🛶', -115.57, 51.18],
].map(([id, name, emoji, lon, lat]) => ({ id: id as string, name: name as string, emoji: emoji as string, at: [lon as number, lat as number] as LonLat }))
