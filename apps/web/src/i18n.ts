import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

const resources = {
  en: {
    translation: {
      appTitle: 'Aster Heat-Treatment ERP',
      signIn: 'Sign in',
      identifierLabel: 'Email or phone',
      passwordLabel: 'Password',
      mfaTitle: 'Two-factor verification',
      mfaPrompt: 'Enter the 6-digit authenticator code or a recovery code.',
      verifyAndSignIn: 'Verify & Sign In',
      navOverview: 'Workspace',
      navStaff: 'Staff & Roles',
      navIntegrations: 'Integrations',
      signOut: 'Sign out',
      stepUpTitle: 'Confirm your identity',
      stepUpPrompt: 'A recent MFA verification is required for this sensitive action.',
    },
  },
};

void i18n.use(initReactI18next).init({
  resources,
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export default i18n;
