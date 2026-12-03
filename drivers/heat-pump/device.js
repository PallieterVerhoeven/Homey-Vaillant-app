'use strict';

const Homey = require('homey');
const VaillantApi = require('../../lib/vaillant-api');
const Logger = require('../../lib/logger');
const { ReauthenticationRequiredError } = require('../../lib/vaillant-authentication');

module.exports = class MyDevice extends Homey.Device {

  async onInit() {
    this.logger = new Logger(this.homey).getLogger();
    this.logger.info('Heat-pump has been initialized');
    this.api = new VaillantApi(this.homey.settings, this.logger, this.homey.app.authentication);

    await this.setAvailable();
    await this.setCapabilities();

    this.updateInterval = setInterval(async () => {
      await this.updatePowerUsage();
      await this.updateSystem();
    }, 60000); // 60 seconds

    await this.updatePowerUsage();
    await this.updateSystem();
  }

  async startHotWaterBoost() {
    try {
      await this.api.setHotWaterBoost(this.getData().id, true, this.getData().controlIdentifier);
    } catch (error) {
      if (error instanceof ReauthenticationRequiredError) {
        await this.setUnavailable('Session expired or provider changed. Please repair the device to log in again.');
      }
      throw error;
    }
  }

  async stopHotWaterBoost() {
    try {
      await this.api.setHotWaterBoost(this.getData().id, false, this.getData().controlIdentifier);
    } catch (error) {
      if (error instanceof ReauthenticationRequiredError) {
        await this.setUnavailable('Session expired or provider changed. Please repair the device to log in again.');
      }
      throw error;
    }
  }

  async setHotWaterTemperature(temperature) {
    try {
      await this.api.setHotWaterTemperature(this.getData().id, temperature, this.getData().controlIdentifier);
    } catch (error) {
      if (error instanceof ReauthenticationRequiredError) {
        await this.setUnavailable('Session expired or provider changed. Please repair the device to log in again.');
      }
      throw error;
    }
  }

  isDesiredHotWaterTemperature(temperature) {
    return temperature === this.getCapabilityValue('desired_hot_water_temperature');
  }

  isCurrentStatus(status) {
    return status.toUpperCase() === this.getCapabilityValue('status').toUpperCase();
  }

  async updatePowerUsage() {
    try {
      const energyUsage = await this.api.getEnergyUsage(this.getData().id);

      await this.setCapabilityValue('measure_power', energyUsage);

      let meterPower = await this.getStoreValue('meter_power') || 0;
      meterPower += this.convertWattToKwh(energyUsage);
      await this.setStoreValue('meter_power', meterPower);
      await this.setCapabilityValue('meter_power', meterPower);
    } catch (error) {
      this.logger.error('Error updating measure_power:', { error: error.message || error });
    }
  }

  convertWattToKwh(value) {
    return value / 60000;
  }

  async onAdded() {
    this.logger.info('Heat-pump has been added');
    await this.updateSystem();
  }

  async onDeleted() {
    this.logger.info('Heat-pump has been deleted');

    if (this.updateInterval) {
      clearInterval(this.updateInterval);
    }
  }

  async updateCapabilityAndTriggerIfChanged(capability, newValue, triggerId, tokens) {
    const oldValue = this.getCapabilityValue(capability);
    await this.setCapabilityValue(capability, newValue);

    if (oldValue !== null && oldValue !== undefined && oldValue !== newValue) {
      const trigger = this.homey.flow.getTriggerCard(triggerId);
      await trigger.trigger(this, tokens);
    }
  }

  async updateSystem() {
    try {
      const system = await this.api.getSystem(this.getData().id, this.getData().controlIdentifier);

      this.logger.info('System updated', { system: JSON.stringify(system) });
      await this.updateCapabilityAndTriggerIfChanged(
        'status',
        system.status,
        'status_changed',
        null,
      );
      await this.updateCapabilityAndTriggerIfChanged(
        'water_pressure',
        system.waterPressure,
        'water_pressure_changed',
        { pressure: system.waterPressure },
      );
      await this.updateCapabilityAndTriggerIfChanged(
        'current_outdoor_temperature',
        system.outdoorTemperature,
        'current_outdoor_temperature_changed',
        { temperature: system.outdoorTemperature },
      );
      await this.updateCapabilityAndTriggerIfChanged(
        'average_outdoor_temperature',
        system.outdoorTemperatureAverage24h,
        'average_outdoor_temperature_changed',
        { temperature: system.outdoorTemperatureAverage24h },
      );
      await this.updateCapabilityAndTriggerIfChanged(
        'current_hot_water_temperature',
        system.hotWaterTemperatureCurrent,
        'current_hot_water_temperature_changed',
        { temperature: system.hotWaterTemperatureCurrent },
      );
      await this.updateCapabilityAndTriggerIfChanged(
        'desired_hot_water_temperature',
        system.hotWaterTemperatureDesired,
        'desired_hot_water_temperature_changed',
        { temperature: system.hotWaterTemperatureDesired },
      );
      await this.setCapabilityValue('current_flow_temperature', system.flowTemperature);
      await this.updateCircuits(system.circuits);
      await this.setAvailable();
    } catch (error) {
      if (error instanceof ReauthenticationRequiredError) {
        await this.setUnavailable('Session expired or provider changed. Please repair the device to log in again.');
        return;
      }
      this.logger.error('Error updating capabilities', { error: error.message || error });
      await this.setAvailable();
    }
  }

  /**
   * Flow temperature, flow setpoint and state per heating circuit.
   *
   * The first circuit (lowest index) keeps the base capabilities (current_flow_temperature,
   * flow_temperature_setpoint, circuit_state) so existing insights and device tags are preserved.
   * Additional circuits use sub-capabilities, e.g. current_flow_temperature.circuit2. Capabilities
   * are only added once the system reports a value, so single-circuit installs only gain the
   * setpoint and state.
   */
  async updateCircuits(circuits) {
    if (!circuits || circuits.length === 0) {
      return;
    }

    const isMultiCircuit = circuits.length > 1;
    const reportedCapabilities = new Set();

    for (const [position, circuit] of circuits.entries()) {
      const number = circuit.index + 1;
      const suffix = position === 0 ? '' : `.circuit${number}`;
      const label = isMultiCircuit ? ` circuit ${number}` : '';
      const flowTemperatureId = `current_flow_temperature${suffix}`;
      const flowSetpointId = `flow_temperature_setpoint${suffix}`;
      const stateId = `circuit_state${suffix}`;
      reportedCapabilities.add(flowTemperatureId);
      reportedCapabilities.add(flowSetpointId);
      reportedCapabilities.add(stateId);

      try {
        // The base flow temperature value is set by updateSystem(), only its title is managed here.
        await this.setCircuitCapability(
          flowTemperatureId,
          position === 0 ? undefined : circuit.flowTemperature,
          { en: `Current flow temperature${label}`, nl: `Huidige aanvoertemperatuur${label}` },
        );
        await this.setCircuitCapability(
          flowSetpointId,
          circuit.flowSetpoint,
          { en: `Flow temperature setpoint${label}`, nl: `Gewenste aanvoertemperatuur${label}` },
        );
        await this.setCircuitCapability(
          stateId,
          this.formatCircuitState(circuit.state),
          { en: `Circuit state${label}`, nl: `Circuitstatus${label}` },
        );
      } catch (error) {
        this.logger.error('Error updating circuit capabilities', { circuit: circuit.index, error: error.message || error });
      }
    }

    // A circuit that is no longer reported must not keep showing a frozen value.
    for (const capabilityId of this.getCircuitCapabilities()) {
      if (!reportedCapabilities.has(capabilityId)) {
        await this.setCapabilityValue(capabilityId, null)
          .catch((error) => this.logger.error('Error clearing circuit capability', { capabilityId, error: error.message || error }));
      }
    }
  }

  /**
   * Adds the capability if needed, applies its title once per device instance (titles are
   * lost when setCapabilities() re-adds a capability) and sets its value.
   * A null value never adds a capability; an undefined value only updates the title.
   */
  async setCircuitCapability(capabilityId, value, title) {
    const hasCapability = this.hasCapability(capabilityId);
    if (!hasCapability && (value === null || value === undefined)) {
      return;
    }
    if (!hasCapability) {
      this.logger.info('Adding circuit capability', { capabilityId });
      await this.addCapability(capabilityId);
      await this.moveCircuitCapabilitiesAfter(capabilityId);
    }

    this.titledCapabilities = this.titledCapabilities || new Set();
    if (!this.titledCapabilities.has(capabilityId)) {
      await this.setCapabilityOptions(capabilityId, { title });
      this.titledCapabilities.add(capabilityId);
    }

    if (value !== undefined) {
      await this.setCapabilityValue(capabilityId, value);
    }
  }

  /**
   * addCapability() appends at the end; re-add the circuit capabilities that should come after
   * the new one so each circuit stays grouped. Their values and titles are set again later in the
   * same updateCircuits() pass, since they belong to the same or a later circuit.
   */
  async moveCircuitCapabilitiesAfter(capabilityId) {
    const ordered = this.getCircuitCapabilities();
    const following = ordered.slice(ordered.indexOf(capabilityId) + 1);
    for (const id of following) {
      await this.removeCapability(id);
      this.titledCapabilities?.delete(id);
    }
    for (const id of following) {
      await this.addCapability(id);
    }
  }

  /**
   * HEATING / COOLING / STANDBY -> Heating / Cooling / Standby. Unknown values are shown as-is.
   */
  formatCircuitState(state) {
    if (!state) {
      return null;
    }
    const lower = String(state).toLowerCase().replace(/_/g, ' ');
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }

  /**
   * Dynamically added circuit capabilities, in display order: setpoint and state of the first
   * circuit, then flow temperature, setpoint and state of each additional circuit.
   */
  getCircuitCapabilities() {
    const kinds = ['current_flow_temperature', 'flow_temperature_setpoint', 'circuit_state'];
    const circuitNumber = (id) => Number(id.split('.circuit')[1] || 0);
    const kindOrder = (id) => kinds.indexOf(id.split('.')[0]);
    return this.getCapabilities()
      .filter((id) => id === 'flow_temperature_setpoint'
        || id === 'circuit_state'
        || kinds.some((kind) => id.startsWith(`${kind}.circuit`)))
      .sort((a, b) => circuitNumber(a) - circuitNumber(b) || kindOrder(a) - kindOrder(b));
  }

  /**
   * onSettings is called when the user updates the device's settings.
   * @param {object} event the onSettings event data
   * @param {object} event.oldSettings The old settings object
   * @param {object} event.newSettings The new settings object
   * @param {string[]} event.changedKeys An array of keys changed since the previous version
   * @returns {Promise<string|void>} return a custom message that will be displayed
   */
  async onSettings({
    oldSettings,
    newSettings,
    changedKeys,
  }) {
    this.logger.info('Heat-pump settings where changed');
  }

  async setCapabilities() {
    // Circuit capabilities are added dynamically; re-add them after the base capabilities so
    // they stay next to current_flow_temperature instead of moving to the top after a restart.
    const circuitCapabilities = this.getCircuitCapabilities();
    for (const capabilityId of circuitCapabilities) {
      await this.removeCapability(capabilityId);
    }

    await this.removeCapability('status');
    await this.removeCapability('water_pressure');
    await this.removeCapability('measure_power');
    await this.removeCapability('meter_power');
    await this.removeCapability('current_outdoor_temperature');
    await this.removeCapability('average_outdoor_temperature');
    await this.removeCapability('current_hot_water_temperature');
    await this.removeCapability('desired_hot_water_temperature');
    await this.removeCapability('current_flow_temperature');
    await this.removeCapability('alarm_tank_empty'); // deprecated

    await this.addCapability('status');
    await this.addCapability('water_pressure');
    await this.addCapability('measure_power');
    await this.addCapability('meter_power');
    await this.addCapability('current_outdoor_temperature');
    await this.addCapability('average_outdoor_temperature');
    await this.addCapability('current_hot_water_temperature');
    await this.addCapability('desired_hot_water_temperature');
    await this.addCapability('current_flow_temperature');

    for (const capabilityId of circuitCapabilities) {
      await this.addCapability(capabilityId);
    }
  }

};
