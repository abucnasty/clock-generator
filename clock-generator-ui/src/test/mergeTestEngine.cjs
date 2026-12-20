// The built worker engine calls these CommonJS exports directly. Use the same modules for the test spies.
exports.mergeTestEngine = () => ({
    trial: require('../../../clock-generator/dist/crafting/trial.js'),
    checks: require('../../../clock-generator/dist/crafting/trial-as-built.js'),
    generator: require('../../../clock-generator/dist/crafting/generate-clock.js'),
    tightener: require('../../../clock-generator/dist/crafting/tighten-verified-clock.js'),
    proof: require('../../../clock-generator/dist/crafting/priced-proof.js'),
});
