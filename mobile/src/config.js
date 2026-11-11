// Set per build profile in eas.json, or locally in mobile/.env:
//   EXPO_PUBLIC_API_URL=http://192.168.1.20:5000
export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:5000';
