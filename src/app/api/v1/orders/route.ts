import { NextResponse } from 'next/server';
export async function POST() { return NextResponse.json({ok:false,error:{code:'NOT_CONFIGURED',message:'Simulated orders are not implemented in the starter. Developer A must connect the persisted workflow.'}},{status:501}); }
