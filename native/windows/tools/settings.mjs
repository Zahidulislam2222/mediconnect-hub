import { readFileSync } from 'node:fs';
import { validatePublicSettings } from '../../../deploy/connected/runtime-settings.mjs';

const policy = JSON.parse(readFileSync(new URL('../../../deploy/connected/provider-policy.json', import.meta.url), 'utf8'));

/** The stores whose signed document addresses may open in a window of the app.
 * @param {unknown} input @returns {string[]} */
export function documentHosts(input) {
  const settings = validatePublicSettings(input);
  const hosts = ['US', 'EU'].flatMap(label => ['DOCTOR_DATA', 'EHR_RECORDS', 'PATIENT_DATA'].map(bucket =>
    `${settings[`VITE_S3_${bucket}_BUCKET_${label}`]}.s3.${settings[`VITE_AWS_REGION_${label}`]}.${policy.awsDnsSuffix}`));
  return [...new Set(hosts)].sort();
}
