import { NextResponse } from 'next/server';
export async function GET() { return NextResponse.json({ok:true,data:{service:'ambassadors-demo',mode:'starter',ready:true}}); }
