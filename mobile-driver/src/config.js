// EXPO_PUBLIC_* values are read from .env at build time (see .env.example).
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://10.0.2.2:4000').replace(/\/$/, '');
export const OFFICE_PHONE = process.env.EXPO_PUBLIC_OFFICE_PHONE || 'REPLACE-WITH-OFFICE-PHONE';

// The office map opens here (Dharmapuri town centre).
export const SERVICE_CENTER = { latitude: 12.1277, longitude: 78.1579 };
