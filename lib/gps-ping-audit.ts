import { arizonaDateKey, arizonaTimeKey } from "./date-time";
import { routeRetentionStart } from "./route-retention";
import type { AdminAuditReport } from "./admin-audit-engine";
import type { RouteSample } from "./location-tracking-engine";

export type GpsEvidenceStatus = "recorded" | "no-loaded-pings" | "outside-retention" | "legacy-coverage-unverified" | "not-tracked" | "future";
// The approved extension is prospective; older empty records may have been purged under the prior policy.
const RETENTION_EXTENSION_APPROVED_DATE = "2026-12-28";
export function classifyGpsEvidence(date:string, count:number, reference:string, tracked:boolean):GpsEvidenceStatus {
  if(date>arizonaDateKey(reference))return "future";
  if(date<routeRetentionStart(reference))return tracked?"outside-retention":"not-tracked";
  if(count>0)return "recorded";
  if(!tracked)return "not-tracked";
  if(arizonaDateKey(reference)>=RETENTION_EXTENSION_APPROVED_DATE&&date<RETENTION_EXTENSION_APPROVED_DATE)return "legacy-coverage-unverified";
  return "no-loaded-pings";
}
export function gpsEvidenceLabel(status:GpsEvidenceStatus):string {
  switch(status){
    case "recorded":return "Saved pings";
    case "outside-retention":return "Outside retention window";
    case "legacy-coverage-unverified":return "Historical coverage unverified (prior retention policy)";
    case "no-loaded-pings":return "No pings in loaded history";
    case "not-tracked":return "Role not tracked";
    case "future":return "Future date";
  }
}
export const gpsCountDisplay=(status:GpsEvidenceStatus,count:number)=>
  status==="recorded"||status==="no-loaded-pings"?String(count):"n/a";
export type GpsPingExportRow = {
  record_type:"ping"|"day_status"; employee:string; user_id:string; phoenix_date:string;
  coverage_status:string; saved_pings:number|null; timestamp_utc?:string; phoenix_time?:string;
  latitude?:number; longitude?:number; accuracy_meters?:number; source?:string;
  sample_id?:string; session_id?:string;
};
export const GPS_PING_COLUMNS=[
  "record_type","employee","user_id","phoenix_date","coverage_status","saved_pings",
  "timestamp_utc","phoenix_time","latitude","longitude","accuracy_meters","source","sample_id","session_id",
] as const;
/** Export only authorized employee-days present in the selected audit, using its snapshot of loaded route samples.
 * Empty or expired days are explicit status rows, not fabricated coordinates. */
export function buildGpsPingExport(report:AdminAuditReport,samples:readonly RouteSample[]):GpsPingExportRow[]{
  const byDay=new Map<string,RouteSample[]>();
  for(const sample of samples){
    const instant=new Date(sample.at);
    if(!Number.isFinite(instant.getTime()))continue;
    const key=JSON.stringify([sample.userId,arizonaDateKey(instant)]);
    const group=byDay.get(key)??[];
    group.push(sample);byDay.set(key,group);
  }
  return [...report.days].sort((a,b)=>a.date.localeCompare(b.date)||a.employee.localeCompare(b.employee)||a.userId.localeCompare(b.userId)).flatMap<GpsPingExportRow>(day=>{
    const rows=(byDay.get(JSON.stringify([day.userId,day.date]))??[]).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)||a.id.localeCompare(b.id));
    const common={employee:day.employee,user_id:day.userId,phoenix_date:day.date,
      coverage_status:gpsEvidenceLabel(day.gpsEvidence),saved_pings:gpsCountDisplay(day.gpsEvidence,day.savedGpsPoints)==="n/a"?null:day.savedGpsPoints};
    if(day.gpsEvidence!=="recorded"||!rows.length)return [{...common,record_type:"day_status" as const}];
    return rows.map(sample=>({...common,record_type:"ping" as const,
      timestamp_utc:new Date(sample.at).toISOString(),phoenix_time:arizonaTimeKey(sample.at),
      latitude:sample.latitude,longitude:sample.longitude,accuracy_meters:sample.accuracyMeters,
      source:sample.source,sample_id:sample.id,session_id:sample.sessionId}));
  });
}
