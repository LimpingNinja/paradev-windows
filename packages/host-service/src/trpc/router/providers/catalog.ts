import {fetchProviderCatalog, stageProviderFromCatalog} from "@superset/agent-setup"
import {TRPCError} from "@trpc/server"
import {z} from "zod"
import {machineOnlyProcedure} from "../../index"

export const localManagement=machineOnlyProcedure.use(({ctx,next})=>{
 if(ctx.isLocalCaller!==true)throw new TRPCError({code:"FORBIDDEN",message:"Manage providers on the machine that runs this host."})
 return next({ctx})
})
const source=z.string().max(2048).refine(value=>{
 try{const url=new URL(value);return url.protocol==="https:"&&!url.username&&!url.password&&!url.hash&&!url.search}catch{return false}
},"Use a public HTTPS catalog URL without credentials, query or fragment.")
const fetchHttps=async(value:string)=>{
 const url=source.parse(value)
 const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(60000),credentials:"omit"})
 return response
}
export const previewCatalog=localManagement.input(z.strictObject({url:source})).mutation(async ({input})=>{
 const {publisher,expiresAt,entries}=await fetchProviderCatalog(input.url,{fetchImpl:fetchHttps})
 return {publisher,expiresAt,entries:entries.map(({id,version,digest,label,description})=>({id,version,digest,label,description}))}
})
export const stage=localManagement.input(z.strictObject({url:source,id:z.string().min(1).max(80),digest:z.string().regex(/^sha256:[a-f0-9]{64}$/)})).mutation(async ({ctx,input})=>{
 const {url:catalog,id,digest}=input
 const result=await stageProviderFromCatalog({catalog,id,digest},{fetchImpl:fetchHttps})
 const {refreshProviders}=await import("../../../chat-v3/providers")
 refreshProviders(ctx.db)
 return {id:result.manifest.id,digest:result.digest}
})
