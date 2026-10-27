import { CLI_EXECUTION_DESCRIPTOR, cliOperation, CLI_CATALOG_DIGEST } from '../../desktop-channel-mvp/shared/cli-execution-contract.mjs';
import {cliReadRegistration} from '../../desktop-channel-mvp/shared/cli-read-contract.mjs';

// One governed CLI asset; official commands own business schemas/risk.
export const deviceExecutionOperations = Object.freeze([Object.freeze({name:'device_cli',descriptor:CLI_EXECUTION_DESCRIPTOR,
  operation:Object.freeze(cliOperation({executableId:'lark-cli',catalogDigest:CLI_CATALOG_DIGEST,mode:'help',argv:['mail'],operation:null}))}),cliReadRegistration]);
