// EXPO_PUBLIC_* values are read from .env at build time (see .env.example).
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:4000').replace(/\/$/, '');
export const OFFICE_PHONE = process.env.EXPO_PUBLIC_OFFICE_PHONE || 'REPLACE-WITH-OFFICE-PHONE';

// Map opens here until the phone reports its own location (Dharmapuri town centre).
export const SERVICE_CENTER = { latitude: 12.1277, longitude: 78.1579 };

// The service area is Tamil Nadu. A phone whose GPS is somewhere else (an emulator, or a trip abroad)
// starts the map on Dharmapuri instead of flying away to it.
export const inServiceArea = (lat, lng) => lat >= 7.9 && lat <= 13.7 && lng >= 76.1 && lng <= 80.5;

// One-tap destinations. City-centre coordinates; customers can search for anything else.
export const POPULAR = [
  { name: 'Salem', lat: 11.6643, lng: 78.146 },
  { name: 'Krishnagiri', lat: 12.5186, lng: 78.2137 },
  { name: 'Hosur', lat: 12.7409, lng: 77.8253 },
  { name: 'Bengaluru', lat: 12.9716, lng: 77.5946 },
  { name: 'Chennai', lat: 13.0827, lng: 80.2707 },
  { name: 'Coimbatore', lat: 11.0168, lng: 76.9558 },
  { name: 'Erode', lat: 11.341, lng: 77.7172 },
  { name: 'Tirupati', lat: 13.6288, lng: 79.4192 },
];
