import type {FirebaseAuthSession} from "./firebase-auth-rest";
import {firebaseFunctionUrl} from "./firebase-functions";
export type AccountComment={id:string;accountId:string;authorId:string;text:string;createdAt:string};
type Result={ok?:boolean;message?:string;comments?:AccountComment[];nextCursor?:string|null;comment?:AccountComment};
async function request(session:FirebaseAuthSession,body:Record<string,unknown>):Promise<Result>{
 const response=await fetch(firebaseFunctionUrl("crmAccountComments"),{
  method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+session.idToken},
  body:JSON.stringify(body),
 });
 const result=await response.json().catch(()=>null) as Result|null;
 if(!response.ok||result?.ok!==true)throw new Error(result?.message||"Comments could not be confirmed. Try again.");
 return result;
}
export async function listAccountComments(session:FirebaseAuthSession,accountId:string,cursor?:string){
 const result=await request(session,{action:"List",accountId,...(cursor?{cursor}:{})});
 if(!Array.isArray(result.comments))throw new Error("Comment history was not confirmed.");
 return{comments:result.comments,nextCursor:result.nextCursor??null};
}
export async function addAccountComment(session:FirebaseAuthSession,accountId:string,text:string,requestId:string){
 const result=await request(session,{action:"Add",accountId,text,requestId});
 if(!result.comment||result.comment.accountId!==accountId||result.comment.text!==text)
  throw new Error("Comment save was not confirmed. Retry without changing the draft.");
 return result.comment;
}
