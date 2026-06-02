"use strict";

/*
 * Firebase project settings
 *
 * 1. Firebase Console -> Project settings -> Your apps -> Web app
 * 2. Copy firebaseConfig values below
 * 3. Set enabled: true
 *
 * Keep Firestore rules private. Recommended rules:
 * match /users/{userId}/healthDashboards/{dashboardId} {
 *   allow read, write: if request.auth != null && request.auth.uid == userId;
 * }
 */

window.HEALTH_FIREBASE_CONFIG = {
  enabled: true,
  dashboardId: "default",
  firebaseConfig: {apiKey: "AIzaSyCvOMAIZEH4ODkdHks5YCStydlzRbkxSxM",
  authDomain: "fitbabe-21110.firebaseapp.com",
  projectId: "fitbabe-21110",
  storageBucket: "fitbabe-21110.firebasestorage.app",
  messagingSenderId: "569455539261",
  appId: "1:569455539261:web:3159ca5c676160ff27e654",
  measurementId: "G-RBGB6HX1NT"
  }
};
