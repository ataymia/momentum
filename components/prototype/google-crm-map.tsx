"use client";
import {useEffect,useRef,useState} from "react";
import type {Account} from "../../lib/types";

type Point={lat:number;lng:number};
type MapInstance={fitBounds:(bounds:Bounds)=>void;setZoom:(zoom:number)=>void};
type Bounds={extend:(p:Point)=>void};
type Marker={setMap:(map:MapInstance|null)=>void;addListener:(event:string,fn:()=>void)=>{remove:()=>void}};
type GeocodeResult={partial_match?:boolean;geometry:{location:{lat:()=>number;lng:()=>number};location_type:string}};
type MapsApi={
  Map:new(el:HTMLElement,options:Record<string,unknown>)=>MapInstance;
  Marker:new(options:Record<string,unknown>)=>Marker;
  LatLngBounds:new()=>Bounds;
  Geocoder:new()=>{geocode:(request:Record<string,unknown>,callback:(results:GeocodeResult[]|null,status:string)=>void)=>void};
  SymbolPath:{CIRCLE:number};
};
type MapsWindow=Window & {google?:{maps?:MapsApi};momentumMapsReady?:()=>void;gm_authFailure?:()=>void};
let loading:Promise<MapsApi>|undefined;
const key=process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY?.trim()??"";
const sessionCoordinates=new Map<string,Point>();
const addressFor=(a:Account)=>a.streetAddress?.trim()?[a.streetAddress,a.city||a.location,a.state||"AZ",a.postalCode,"USA"].filter(Boolean).join(", "):"";
const addressKey=(a:Account)=>a.id+"|"+addressFor(a);
const savedPoint=(a:Account):Point|undefined=>Number.isFinite(a.latitude)&&Number.isFinite(a.longitude)&&Math.abs(a.latitude!)<=90&&Math.abs(a.longitude!)<=180?{lat:a.latitude!,lng:a.longitude!}:undefined;
export const prospectColor=(score?:number)=>score===undefined?"#64748b":`hsl(${score<=5?(score-1)*15:60+(score-5)*12} 85% 43%)`;
export function googleMapsConfigured(){return Boolean(key);}
function loadMaps():Promise<MapsApi>{
  const w=window as MapsWindow;
  if(w.google?.maps?.Map)return Promise.resolve(w.google.maps);
  if(!key)return Promise.reject(new Error("Google Maps browser key is not configured."));
  if(!loading)loading=new Promise<MapsApi>((resolve,reject)=>{
    const script=document.createElement("script");
    const timeout=window.setTimeout(()=>reject(new Error("Google Maps did not load.")),15000);
    w.momentumMapsReady=()=>{window.clearTimeout(timeout);const maps=w.google?.maps;if(maps?.Map)resolve(maps);else reject(new Error("Google Maps initialization failed."));};
    script.async=true;
    script.src="https://maps.googleapis.com/maps/api/js?key="+encodeURIComponent(key)+"&loading=async&callback=momentumMapsReady&v=quarterly";
    script.onerror=()=>{window.clearTimeout(timeout);reject(new Error("Google Maps could not be loaded."));};
    document.head.appendChild(script);
  });
  return loading;
}
export type AccountMapPin={account:Account;score?:number;customer:boolean};
export function GoogleCrmMap({pins,onSelect}:{pins:AccountMapPin[];onSelect:(id:string)=>void}){
  const el=useRef<HTMLDivElement>(null),mapRef=useRef<MapInstance|null>(null),markers=useRef<Marker[]>([]);
  const [maps,setMaps]=useState<MapsApi|null>(null),[error,setError]=useState(""),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false),[result,setResult]=useState("");
  const [attempted,setAttempted]=useState<Set<string>>(()=>new Set());
  const cancelled=useRef(false);
  useEffect(()=>{
    cancelled.current=false;
    if(!key)return;
    let alive=true;
    const w=window as MapsWindow;
    const oldAuth=w.gm_authFailure;
    w.gm_authFailure=()=>{if(alive)setError("Google Maps authorization failed. Check API enablement, billing and website restrictions.");oldAuth?.();};
    loadMaps().then(api=>{if(alive&&el.current){mapRef.current=new api.Map(el.current,{center:{lat:33.45,lng:-112.07},zoom:9,mapTypeControl:false,streetViewControl:false});setMaps(api);}}).catch(e=>{if(alive)setError(e instanceof Error?e.message:"Map unavailable.");});
    return()=>{alive=false;cancelled.current=true;w.gm_authFailure=oldAuth;markers.current.forEach(m=>m.setMap(null));markers.current=[];mapRef.current=null;};
  },[]);
  useEffect(()=>{
    if(!maps||!mapRef.current)return;
    markers.current.forEach(m=>m.setMap(null));markers.current=[];
    const bounds=new maps.LatLngBounds();
    let count=0;
    for(const pin of pins){
      const p=savedPoint(pin.account)??sessionCoordinates.get(addressKey(pin.account));
      if(!p)continue;
      const color=prospectColor(pin.score);
      const marker=new maps.Marker({map:mapRef.current,position:p,title:pin.account.name+" · "+(pin.score===undefined?"Not rated":pin.score+"/10")+(pin.customer?" · Customer":" · Prospect"),icon:{path:pin.customer?maps.SymbolPath.CIRCLE:"M 0,-20 C -8,-20 -12,-14 -12,-7 C -12,0 0,12 0,12 C 0,12 12,0 12,-7 C 12,-14 8,-20 0,-20 Z",scale:pin.customer?8:0.85,fillColor:color,fillOpacity:1,strokeColor:"#ffffff",strokeWeight:2}});
      marker.addListener("click",()=>onSelect(pin.account.id));
      markers.current.push(marker);bounds.extend(p);count++;
    }
    if(count){mapRef.current.fitBounds(bounds);if(count===1)mapRef.current.setZoom(15);}
    return()=>{markers.current.forEach(m=>m.setMap(null));markers.current=[];};
  },[maps,pins,onSelect,revision]);
  const pending=pins.filter(({account:a})=>!savedPoint(a)&&!sessionCoordinates.has(addressKey(a))&&addressFor(a)&&!attempted.has(addressKey(a)));
  const geocode=async()=>{
    if(!maps||busy)return;
    setBusy(true);setResult("");
    let mapped=0,failed=0;
    const coder=new maps.Geocoder();
    try{
      for(const {account:a} of pending.slice(0,25)){
        if(cancelled.current)break;
        const id=addressKey(a);
        const outcome=await new Promise<{status:string;point?:Point}>(resolve=>{
          const timeout=window.setTimeout(()=>resolve({status:"TIMEOUT"}),12000);
          coder.geocode({address:addressFor(a),region:"us",componentRestrictions:{country:"US"}},(results,status)=>{
            window.clearTimeout(timeout);
            const first=results?.[0];
            resolve({status,point:status==="OK"&&first&&!first.partial_match&&["ROOFTOP","RANGE_INTERPOLATED"].includes(first.geometry.location_type)?{lat:first.geometry.location.lat(),lng:first.geometry.location.lng()}:undefined});
          });
        });
        if(cancelled.current)break;
        if(outcome.status==="OVER_QUERY_LIMIT"||outcome.status==="REQUEST_DENIED"||outcome.status==="TIMEOUT"){setResult("Geocoding stopped: "+outcome.status+". Check Google configuration or retry later.");break;}
        setAttempted(previous=>new Set([...previous,id]));
        if(outcome.point){sessionCoordinates.set(id,outcome.point);mapped++;}else failed++;
        setRevision(v=>v+1);
      }
      setResult(previous=>previous||mapped+" located; "+failed+" need address review.");
    }catch(e){setResult(e instanceof Error?e.message:"Address lookup failed.");}
    finally{setBusy(false);}
  };
  const located=pins.filter(({account:a})=>savedPoint(a)||sessionCoordinates.has(addressKey(a))).length;
  if(!key)return <p role="status">Google Maps needs a website-restricted NEXT_PUBLIC_GOOGLE_MAPS_API_KEY. The directory and coordinate fallback remain available.</p>;
  return <section aria-label="Google Maps account locations">
    {error&&<p role="alert">{error}</p>}
    <div ref={el} style={{height:460,width:"100%",borderRadius:12,background:"#e2e8f0"}} aria-label="Interactive street map"/>
    <div className="prototype-controls"><span>{located} of {pins.length} locations mapped</span><button type="button" disabled={!maps||busy||!pending.length} onClick={()=>void geocode()}>{busy?"Locating businesses…":"Locate next "+Math.min(25,pending.length)+" addresses"}</button><button type="button" disabled={busy} onClick={()=>{setAttempted(new Set());setRevision(v=>v+1);}}>Retry unresolved addresses</button></div>
    <p className="prototype-note">Address lookup uses Google geocoding in batches of up to 25 and may incur charges. Missing or ambiguous street addresses are not guessed. Newly resolved coordinates are session-only; existing saved coordinates are reused.</p>
    {result&&<p role="status">{result}</p>}
  </section>;
}
