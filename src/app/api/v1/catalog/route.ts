import { products } from '@/fixtures/demo-data';
import { NextResponse } from 'next/server';
export async function GET() { return NextResponse.json({ok:true,data:products}); }
