/* eslint-disable max-len, comma-spacing, key-spacing, indent, object-curly-spacing, curly, brace-style, keyword-spacing, arrow-parens, space-before-blocks, require-jsdoc, valid-jsdoc */
type Access={role?:unknown;accountState?:unknown;managerId?:unknown;team?:unknown};
export function canAccessCommentThread(uid:string,actor:Access|undefined,ownerId:string,owner?:Access):boolean{
 if(!uid||actor?.accountState!=="Active")return false;
 if(actor.role==="Administrator")return true;
 if(actor.role==="Sales Representative")return ownerId===uid;
 if(actor.role!=="Sales Manager")return false;
 return ownerId===uid||Boolean(ownerId&&owner?.role==="Sales Representative"&&
  owner.accountState==="Active"&&owner.managerId===uid&&owner.team==="Sales");
}
export function validCommentText(value:unknown):boolean{
 return typeof value==="string"&&value.trim().length>0&&value.length<=4000&&
  !Array.from(value).some(c=>{const n=c.charCodeAt(0);return (n<32&&n!==9&&n!==10&&n!==13)||n===127;});
}
