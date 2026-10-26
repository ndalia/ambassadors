import { NextResponse } from 'next/server';
export async function POST() { return NextResponse.json({ok:false,error:{code:'NOT_CONFIGURED',message:'Campaign preview mutation has not been implemented; the UI currently shows sample recommendations.'}},{status:501}); }
