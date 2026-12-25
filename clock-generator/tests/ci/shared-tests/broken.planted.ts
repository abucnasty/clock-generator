// Fails while it is loaded, so its hooks never run. The next file must not be blamed for what it leaves
process.env.PLANTED_AND_FAILED = '1';
throw new Error('planted failure');
