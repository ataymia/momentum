import assert from "node:assert/strict";
import test from "node:test";
import {ROUTE_RETENTION_DAYS,routeRetentionStart,routeReviewDates,retainRouteEvidence,routeDateWithinRetention} from "../lib/route-retention";
import {normalizeFieldTrackingState, type RouteSample} from "../lib/location-tracking-engine";

const now="2026-10-20T13:00:00-07:00";
test("40 Arizona review dates include today and thirty-nine preceding calendar days",()=>{
  const dates=routeReviewDates(now);
  assert.equal(dates.length,40);
  assert.equal(dates[0],"2026-10-20");
  assert.equal(dates.at(-1),"2026-09-11");
  assert.equal(routeRetentionStart(now),"2026-09-11");
  assert.equal(routeDateWithinRetention("2026-09-10",now),false);
  assert.equal(routeDateWithinRetention("2026-09-11",now),true);
});
test("route retention drops previous days outside the window and future-dated samples",()=>{
  const records=[
    {id:"fresh",at:"2026-10-20T09:00:00-07:00"},
    {id:"boundary",at:"2026-09-11T00:00:00-07:00"},
    {id:"old",at:"2026-09-10T23:59:59-07:00"},
    {id:"future",at:"2026-10-21T00:00:00-07:00"},
    {id:"invalid",at:"not-a-date"},
  ];
  assert.deepEqual(retainRouteEvidence(records,now).map(row=>row.id),["fresh","boundary"]);
});

test("full previous calendar month is available for early following-month review",()=>{
  const reportDay="2026-12-10T12:00:00-07:00";
  assert.equal(ROUTE_RETENTION_DAYS,40);
  assert.equal(routeRetentionStart(reportDay),"2026-11-01");
  assert.equal(routeDateWithinRetention("2026-11-30",reportDay),true);
  assert.equal(routeDateWithinRetention("2026-10-31",reportDay),false);
  assert.equal(routeRetentionStart("2027-01-09T12:00:00-07:00"),"2026-12-01");
});
test("normalization preserves more than 10,000 retained team pings rather than truncating older employee routes",()=>{
  // 11 employees, 1,000 valid retained samples each; no schema or per-user permissions change.
  const instant=new Date().toISOString();
  const samples:RouteSample[]=Array.from({length:11_000},(_,i)=>({
    id:"route-"+i,userId:"rep-"+Math.floor(i/1000),sessionId:"session-"+Math.floor(i/1000),
    at:instant,latitude:33.5,longitude:-112,accuracyMeters:20,source:"Route",
  }));
  const normalized=normalizeFieldTrackingState({samples});
  assert.equal(normalized.samples.length,samples.length);
  assert.equal(normalized.samples.filter(row=>row.userId==="rep-10").length,1000);
});
