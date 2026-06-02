# Firebase setup

1. Firebase Console-da Web app yaradın və config məlumatlarını `firebase_config.js` faylına yazın.
2. `enabled: true` edin.
3. Authentication -> Sign-in method -> Google provider aktiv edin.
4. Firestore Database yaradın.
5. Firestore Rules olaraq `firestore.rules` faylındakı qaydaları deploy edin.
6. App-i `file://` əvəzinə localhost və ya Firebase Hosting ilə açın.

Cloud path:

```text
users/{uid}/healthDashboards/default
```

Security model:

- Hər istifadəçi yalnız öz `uid` path-ində oxuya və yaza bilər.
- Login olmayan istifadəçi Firestore datasına giriş ala bilmir.
