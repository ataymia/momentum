"use client";
import {useEffect,useRef,useState} from "react";
import type {FormEvent} from "react";
import type {Account} from "../../lib/types";
import {useWorkspace} from "../../lib/workspace-context";
import {useFirebaseSessionOptional} from "../../lib/firebase-session-context";
import {canStartAccountOrder} from "../../lib/access";
import {addAccountComment,listAccountComments,type AccountComment} from "../../lib/firebase-crm-comments";

export function CrmCustomerComments({account}:{account:Account}){
 const {data,currentUser}=useWorkspace(),firebase=useFirebaseSessionOptional();
 const permitted=canStartAccountOrder(data,currentUser,account);
 const session=firebase?.session;
 // Key by identity and record so neither drafts nor history cross accounts or sessions.
 if(!permitted)return <section className="prototype-panel"><h2>Comments and notes</h2><p className="prototype-note">Internal comments are available to assigned sales staff and authorized managers.</p></section>;
 return <CommentThread key={currentUser?.id+":"+account.id} account={account} session={session??null}/>;
}
function CommentThread({account,session}:{account:Account;session:NonNullable<ReturnType<typeof useFirebaseSessionOptional>>["session"]}){
 const {data}=useWorkspace();
 const [comments,setComments]=useState<AccountComment[]>([]);
 const [cursor,setCursor]=useState<string|null>(null);
 const [draft,setDraft]=useState("");
 const [loading,setLoading]=useState(true);
 const [saving,setSaving]=useState(false);
 const [error,setError]=useState("");
 const [confirmed,setConfirmed]=useState("");
 const [refresh,setRefresh]=useState(0);
 const retry=useRef<{text:string;id:string}|null>(null);
 const submitting=useRef(false);
 const token=session?.idToken;
 useEffect(()=>{
  if(!session)return;
  let live=true;
  listAccountComments(session,account.id).then(result=>{
   if(live){setComments(result.comments);setCursor(result.nextCursor);setError("");}
  }).catch(e=>{if(live){setComments([]);setCursor(null);setError(e instanceof Error?e.message:"Could not load comments.");}})
   .finally(()=>{if(live)setLoading(false);});
  return()=>{live=false;};
 },[session,account.id,refresh]);
 const submit=async(e:FormEvent<HTMLFormElement>)=>{
  e.preventDefault();
  const text=draft.trim();
  if(!session||submitting.current||!text||text.length>4000)return;
  if(!retry.current||retry.current.text!==text)retry.current={text,id:crypto.randomUUID()};
  submitting.current=true;setSaving(true);setError("");setConfirmed("");
  try{
   const comment=await addAccountComment(session,account.id,text,retry.current.id);
   setComments(old=>[comment,...old.filter(c=>c.id!==comment.id)]);
   setDraft("");retry.current=null;setConfirmed("Comment saved.");
  }catch(e){setError(e instanceof Error?e.message:"Save unconfirmed. Your draft is retained.");}
  finally{submitting.current=false;setSaving(false);}
 };
 const older=async()=>{
  if(!session||!cursor||loading||saving)return;
  setLoading(true);setError("");
  try{
   const result=await listAccountComments(session,account.id,cursor);
   setComments(old=>[...old,...result.comments.filter(c=>!old.some(x=>x.id===c.id))]);
   setCursor(result.nextCursor);
  }catch(e){setError(e instanceof Error?e.message:"Unable to load older comments.");}
  finally{setLoading(false);}
 };
 return <section className="prototype-panel" aria-label="Internal account comments">
  <h2>Comments and notes</h2><p className="prototype-note">Internal history for {account.locationName??account.name}. Comments are attributed and retained; customers cannot see this thread.</p>
  {account.notes&&<div className="prototype-activity"><strong>Existing account notes</strong><span style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{account.notes}</span></div>}
  {!token?<p role="status">Sign in to the connected workspace to view or add internal comments.</p>:<>
   <form onSubmit={submit}>
    <label htmlFor="account-comment-text">Add a comment or note</label>
    <textarea id="account-comment-text" rows={4} required maxLength={4000} value={draft} disabled={saving} onChange={e=>setDraft(e.target.value)} placeholder="Visit outcome, buyer feedback, follow-up details…" style={{width:"100%",boxSizing:"border-box"}}/>
    <div className="prototype-controls"><button className="prototype-primary-action" type="submit" disabled={saving||loading||!draft.trim()}>{saving?"Saving…":"Post comment"}</button><button type="button" disabled={saving||loading} onClick={()=>{setLoading(true);setRefresh(n=>n+1);}}>Refresh comments</button><small>{draft.length}/4000</small></div>
   </form>
   {error&&<p role="alert">{error}</p>}
   {confirmed&&<p role="status">{confirmed}</p>}
   {loading&&<p role="status">Loading comments…</p>}
   {!loading&&!error&&!comments.length&&<p>No comments yet. Add the first note above.</p>}
   {comments.map(comment=><div key={comment.id} className="prototype-activity"><strong>{data.users.find(u=>u.id===comment.authorId)?.name??"Employee "+comment.authorId}</strong><small>{new Date(comment.createdAt).toLocaleString("en-US",{timeZone:"America/Phoenix"})} AZ</small><span style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{comment.text}</span></div>)}
   {cursor&&<button type="button" disabled={loading||saving} onClick={older}>Load older comments</button>}
  </>}
 </section>;
}
