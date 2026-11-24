import { pool } from './pool.js';

const hospitals = [
  ['Apollo Hospitals', 'Bannerghatta Road', 'Bengaluru', 12.8933, 77.5970, true],
  ['Fortis Hospital', 'Bannerghatta Road', 'Bengaluru', 12.8899, 77.5969, true],
  ['Manipal Hospital', 'Old Airport Road', 'Bengaluru', 12.9592, 77.6487, true],
  ['Narayana Health City', 'Bommasandra', 'Bengaluru', 12.8080, 77.6950, false],
  ['Sakra World Hospital', 'Bellandur', 'Bengaluru', 12.9308, 77.6840, false],
  ['Aster CMI Hospital', 'Hebbal', 'Bengaluru', 13.0569, 77.5921, false],
  ['Apollo Hospitals', 'Greams Road', 'Chennai', 13.0604, 80.2526, true],
  ['MIOT International', 'Manapakkam', 'Chennai', 13.0185, 80.1796, false],
  ['Kauvery Hospital', 'Alwarpet', 'Chennai', 13.0330, 80.2520, false],
];

try {
  const { rows: existing } = await pool.query('SELECT COUNT(*)::int AS n FROM hospitals');
  if (existing[0].n === 0) {
    for (const h of hospitals) {
      await pool.query(
        'INSERT INTO hospitals (name,address,city,lat,lng,partnered) VALUES ($1,$2,$3,$4,$5,$6)',
        h,
      );
    }
    console.log(`Seeded ${hospitals.length} hospitals.`);
  }

  // Demo users
  const demo = [
    ['+919999999999', 'Priya Sharma', 'family'],
    ['+919888888888', 'Ravi Kumar', 'attendant'],
    ['+919777777777', 'Arun Kumar', 'attendant'],
    ['+919000000000', 'Admin', 'admin'],
  ];
  for (const [phone, name, role] of demo) {
    const { rows } = await pool.query(
      `INSERT INTO users (phone,name,role,aadhaar_verified)
       VALUES ($1,$2,$3,TRUE) ON CONFLICT (phone) DO UPDATE SET name=EXCLUDED.name, role=EXCLUDED.role
       RETURNING id, role`,
      [phone, name, role],
    );
    if (rows[0].role === 'attendant') {
      await pool.query(
        `INSERT INTO attendants (user_id,id_verified,police_verified,rating,jobs_done,status,vehicle)
         VALUES ($1,TRUE,TRUE,4.8,120,'available','KA 05 AB 1234')
         ON CONFLICT (user_id) DO NOTHING`,
        [rows[0].id],
      );
    }
  }
  console.log('Seeded demo users.');

  // Demo patient for family
  const { rows: fam } = await pool.query(`SELECT id FROM users WHERE phone='+919999999999'`);
  const { rows: pat } = await pool.query('SELECT COUNT(*)::int AS n FROM patients WHERE family_id=$1', [fam[0].id]);
  if (pat[0].n === 0) {
    await pool.query(
      `INSERT INTO patients (family_id,name,age,gender,condition,mobility,emergency_contact)
       VALUES ($1,'Lakshmi Devi',68,'Female','Diabetes','walk','+919876512345')`,
      [fam[0].id],
    );
    console.log('Seeded demo patient.');
  }
  console.log('Seed complete.');
} catch (e) {
  console.error('Seed failed:', e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}