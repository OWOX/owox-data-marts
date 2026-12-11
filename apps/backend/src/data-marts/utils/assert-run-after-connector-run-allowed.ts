import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import {
  DataDestinationType,
  isPullBasedDataDestinationType,
} from '../data-destination-types/enums/data-destination-type.enum';
import { DataMartDefinitionType } from '../enums/data-mart-definition-type.enum';

export function assertRunAfterConnectorRunAllowed(
  destinationType: DataDestinationType,
  definitionType: DataMartDefinitionType | null | undefined,
  userId: string | undefined
): void {
  if (!userId) {
    throw new BusinessViolationException('Running a report after a connector run needs a user.');
  }
  if (definitionType !== DataMartDefinitionType.CONNECTOR) {
    throw new BusinessViolationException(
      'Running a report after a connector run is available only for Connector Data Marts.'
    );
  }
  if (isPullBasedDataDestinationType(destinationType)) {
    throw new BusinessViolationException(
      `Destination type ${destinationType} cannot run after a connector run.`
    );
  }
}
