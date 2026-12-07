// LOT 01 fail-closed runtime. Inherited Compute input/production targets
// are not verified for FBMN. Stop before exposing a credential, connecting
// to a database, granting an administrator, importing a pack or listening.
console.error("FBMN production startup locked: independent target and runtime policy not yet verified");
process.exitCode = 1;
