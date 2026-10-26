import { NextResponse } from 'next/server';
export async function POST() { return NextResponse.json({ok:false,error:{code:'NOT_CONFIGURED',message:'Demo consent must be issued from a verified customer confirmation. Developer A has not implemented this yet.'}},{status:501}); }
