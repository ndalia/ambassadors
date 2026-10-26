import { NextResponse } from 'next/server';
export async function GET() { return NextResponse.json({ok:false,error:{code:'NOT_CONFIGURED',message:'Run trace not yet implemented by Developer A.'}},{status:501}); }
