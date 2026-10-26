import { NextResponse } from 'next/server';
export async function POST() { return NextResponse.json({ok:false,error:{code:'NOT_CONFIGURED',message:'Manager playbook approval not yet implemented by Developer A.'}},{status:501}); }
