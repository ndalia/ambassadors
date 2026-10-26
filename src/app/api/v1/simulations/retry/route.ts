import { NextResponse } from 'next/server';
export async function POST() { return NextResponse.json({ok:false,error:{code:'NOT_CONFIGURED',message:'Retry automation not yet implemented.'}},{status:501}); }
