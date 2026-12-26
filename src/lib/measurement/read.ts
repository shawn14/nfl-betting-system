import { freshCache } from '@/lib/fresh-cache';
import { getAdminDb } from '@/lib/firebase-admin';
import { MeasurementStore } from './store';
import { measurementReport } from './report';
const cachedSummary=()=>freshCache('prediction-measurement-v1-producer-cohorts',300,()=>measurementReport(new MeasurementStore(getAdminDb())));
export async function readMeasurement(includeEvidence=false) {
  if(process.env.FEATURE_MEASUREMENT_ENABLED!=='1') return {state:'disabled' as const,report:null};
  try { return {state:'available' as const,report:includeEvidence ? await measurementReport(new MeasurementStore(getAdminDb()),Date.now(),true) : await cachedSummary()}; }
  catch(error) { console.error('Measurement report unavailable',error); return {state:'unavailable' as const,report:null}; }
}
