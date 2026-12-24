// src/aws-config.ts
import { type ResourcesConfig } from 'aws-amplify';
import { publicEnv, optionalCmsUrl } from './config/env';
import { clientIdFor, getSignedInClient, usesIdentityPool } from './lib/signed-in-client';

// 🟢 1. Amplify Configuration Builder
// Configures the app client the current session was signed in with (T8-90): Amplify keys stored tokens by client id,
// so a doctor, admin or staff reload under the patient client found no session. Without a remembered client the
// patient client is used, as before. Only the environment names the chosen client needs are read.
export const getAwsConfig = (): ResourcesConfig => {
  const marker = getSignedInClient();
  const region = marker?.region ?? (localStorage.getItem('userRegion') === 'EU' ? 'EU' : 'US');
  const isEU = region === 'EU';
  const kind = marker?.kind ?? 'patient';

  const cognito = {
    userPoolId: isEU
      ? publicEnv("VITE_COGNITO_USER_POOL_ID_EU")
      : publicEnv("VITE_COGNITO_USER_POOL_ID_US"),
    userPoolClientId: clientIdFor({ kind, region }),
    loginWith: {
      email: true,
    },
    signUpVerificationMethod: 'code' as const,
  };

  // Admin and staff never get the identity pool (it trusts only the patient and doctor clients) nor patient storage.
  if (!usesIdentityPool(kind)) return { Auth: { Cognito: cognito } };

  return {
    Auth: {
      Cognito: {
        ...cognito,
        identityPoolId: isEU
          ? publicEnv("VITE_COGNITO_IDENTITY_POOL_ID_EU")
          : publicEnv("VITE_COGNITO_IDENTITY_POOL_ID_US"),
      },
    },
    Storage: {
      S3: {
        bucket: isEU 
          ? publicEnv("VITE_S3_PATIENT_DATA_BUCKET_EU")
          : publicEnv("VITE_S3_PATIENT_DATA_BUCKET_US"),
        
        region: isEU 
          ? publicEnv("VITE_AWS_REGION_EU")
          : publicEnv("VITE_AWS_REGION_US"),
      }
    }
  };
};

// 🟢 2. Professional Resource Registry (The missing function)
export const getRegionalResources = () => {
  const region = localStorage.getItem('userRegion') || 'US';
  const isEU = region === 'EU';

  return {
    region: isEU 
      ? publicEnv("VITE_AWS_REGION_EU")
      : publicEnv("VITE_AWS_REGION_US"),
    buckets: {
      patient: isEU 
        ? publicEnv("VITE_S3_PATIENT_DATA_BUCKET_EU")
        : publicEnv("VITE_S3_PATIENT_DATA_BUCKET_US"),
      
      // Selfie + ID + Diploma go here
      doctor: isEU 
        ? publicEnv("VITE_S3_DOCTOR_DATA_BUCKET_EU")
        : publicEnv("VITE_S3_DOCTOR_DATA_BUCKET_US"),

      // Keep EHR separate for high-security clinical audits
      ehr: isEU 
        ? publicEnv("VITE_S3_EHR_RECORDS_BUCKET_EU")
        : publicEnv("VITE_S3_EHR_RECORDS_BUCKET_US"),
    }
  };
};

// Export constants
const region = localStorage.getItem('userRegion') || 'US';
export const STRAPI_URL = optionalCmsUrl();
export const getS3BucketUrl = (role: 'patient' | 'doctor' = 'patient') => {
  const { buckets } = getRegionalResources();
  const targetBucket = role === 'doctor' ? buckets.doctor : buckets.patient;
  return `https://${targetBucket}.s3.amazonaws.com`;
};

