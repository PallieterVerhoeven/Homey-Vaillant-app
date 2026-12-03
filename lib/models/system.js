'use strict';


class System {
  constructor(
    outdoorTemperature,
    outdoorTemperatureAverage24h,
    waterPressure,
    status,
    // dwh
    hotWaterTemperatureCurrent,
    hotWaterTemperatureDesired,
    flowTemperature,
    circuits = [],
  ) {
    this.outdoorTemperature = outdoorTemperature;
    this.outdoorTemperatureAverage24h = outdoorTemperatureAverage24h;
    this.waterPressure = waterPressure;
    this.status = status;
    this.hotWaterTemperatureCurrent = hotWaterTemperatureCurrent;
    this.hotWaterTemperatureDesired = hotWaterTemperatureDesired;
    this.flowTemperature = flowTemperature;
    this.circuits = circuits;
  }

  isWaterPressureSafe() {
    return this.waterPressure >= 1.0 && this.waterPressure <= 2.0;
  }

  static mapResponse(response) {
    return new System(
      response.state.system.outdoorTemperature,
      response.state.system.outdoorTemperatureAverage24h,
      response.state.system.systemWaterPressure,
      response.state.system.energyManagerState,
      this.getCurrentHotWaterTemperature(response),
      this.getDesiredHotWaterTemperature(response),
      this.getFlowTemperature(response),
      this.getCircuits(response),
    );
  }

  /**
   * All heating circuits, sorted by index. The setpoint is the flow temperature the
   * system currently aims for (0 when the circuit has no heat demand, missing on some systems).
   */
  static getCircuits(response) {
    return (response.state.circuits ?? [])
      // The index identifies the circuit (and its capability ids): skip malformed entries.
      .filter((circuit) => Number.isInteger(circuit.index))
      .map((circuit) => ({
        index: circuit.index,
        flowTemperature: circuit.currentCircuitFlowTemperature ?? null,
        flowSetpoint: circuit.heatingCircuitFlowSetpoint ?? null,
      }))
      .sort((a, b) => a.index - b.index);
  }

  static getCurrentHotWaterTemperature(response) {
    return response.state.dhw?.[0]?.currentDhwTemperature
      ?? response.state.domesticHotWater?.[0]?.currentDhwTemperature
      ?? null;
  }

  static getDesiredHotWaterTemperature(response) {
    return response.configuration.dhw?.[0]?.tappingSetpoint
      ?? response.configuration.domesticHotWater?.[0]?.tappingSetpoint
      ?? null;
  }

  static getFlowTemperature(response) {
    // First circuit (lowest index); additional circuits are exposed through getCircuits().
    return this.getCircuits(response)[0]?.flowTemperature ?? null;
  }
}

module.exports = System;

