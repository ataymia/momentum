/* eslint-disable max-len, comma-spacing, key-spacing, indent, object-curly-spacing, curly, brace-style, keyword-spacing, arrow-parens, space-before-blocks, one-var, require-jsdoc, valid-jsdoc */
import {getFirestore} from "firebase-admin/firestore";
import {canAccessCommentThread,validCommentText} from "./crm-comment-policy";
type Row=Record<string,unknown>;
const obj=(x:unknown):x is Row=>Boolean(x&&typeof x==="object"&&!Array.isArray(x));
const txt=(x:unknown)=>typeof x==="string"?x.trim():"";
const id=/^[A-Za-z0-9_-]{1,128}$/;
const requestPattern=/^[A-Za-z0-9_-]{16,80}$/;
export class CrmCommentError extends Error{
 constructor(public readonly status:number,message:string){super(message);}
}
export async function accountComments(uid:string,raw:unknown){
 if(!id.test(uid)||!obj(raw)||!id.test(txt(raw.accountId)))
  throw new CrmCommentError(400,"Invalid account comment request.");
 const accountId=txt(raw.accountId),action=txt(raw.action);
 if(!["List","Add"].includes(action)||Object.keys(raw).some(k=>!(action==="Add"?
  ["action","accountId","text","requestId"]:["action","accountId","cursor"]).includes(k)))
  throw new CrmCommentError(400,"Invalid comment fields.");
 const body=txt(raw.text),requestId=txt(raw.requestId),cursor=txt(raw.cursor);
 if(action==="Add"&&(!validCommentText(raw.text)||!requestPattern.test(requestId)))
  throw new CrmCommentError(400,"Enter a comment of 1–4,000 characters.");
 if(action==="List"&&raw.cursor!==undefined&&
   (typeof raw.cursor!=="string"||!/^[A-Za-z0-9_-]{1,220}$/.test(cursor)))
  throw new CrmCommentError(400,"Invalid history cursor.");
 const db=getFirestore(),thread=db.collection("crmAccountCommentThreads").doc(accountId).collection("comments");
 return db.runTransaction(async tx=>{
  const [actorSnap,accountsSnap]=await Promise.all([
   tx.get(db.doc("userAccess/"+uid)),tx.get(db.doc("domains/workspace/fields/accounts")),
  ]);
  const actor=actorSnap.data(),items=accountsSnap.data()?.items;
  const account=Array.isArray(items)?items.filter(obj).find(a=>txt(a.id)===accountId):undefined;
  if(!account)throw new CrmCommentError(404,"Account not available.");
  const ownerId=txt(account.ownerId);
  const owner=txt(actor?.role)==="Sales Manager"&&ownerId&&ownerId!==uid&&id.test(ownerId)?
   (await tx.get(db.doc("userAccess/"+ownerId))).data():undefined;
  if(!canAccessCommentThread(uid,actor,ownerId,owner))
   throw new CrmCommentError(403,"Comments are limited to assigned sales accounts and authorized managers.");
  if(action==="List"){
   let query=thread.orderBy("createdAt","desc").limit(51);
   if(cursor){
    const after=await tx.get(thread.doc(cursor));
    if(!after.exists)throw new CrmCommentError(400,"History cursor expired. Refresh comments.");
    query=query.startAfter(after);
   }
   const result=await tx.get(query),page=result.docs.slice(0,50);
   return{comments:page.map(d=>d.data()),nextCursor:result.docs.length>50?page[49].id:null};
  }
  const ref=thread.doc(uid+"_"+requestId),prior=await tx.get(ref);
  if(prior.exists){
   const saved=prior.data();
   if(saved?.authorId!==uid||saved?.text!==body)
    throw new CrmCommentError(409,"Comment request already used.");
   return{comment:saved,replayed:true};
  }
  const comment={id:ref.id,accountId,authorId:uid,text:body,createdAt:new Date().toISOString()};
  tx.create(ref,comment);
  return{comment,replayed:false};
 });
}
